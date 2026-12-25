import { Authenticator, errors, symbols } from '@adonisjs/auth'
import type { SessionGuardEvents } from '@adonisjs/auth/types/session'
import { configProvider } from '@adonisjs/core'
import type { Emitter } from '@adonisjs/core/events'
import { test } from '@japa/runner'
import { createManagedGuard } from '../src/http/guard.ts'
import { ManagedRoutes } from '../src/http/route_registration.ts'
import { fakeManagedHttp } from './helpers/managed_http_fakes.ts'
import { defineConfig } from '../src/config.ts'
import { accountKitSessionGuard } from '../src/auth/session_guard.ts'
import { E_INVALID_CREDENTIALS, E_ACCOUNT_KIT_INVALID_SESSION } from '../src/errors.ts'
import type { AccountUser, UserId } from '../src/types.ts'
import { useTestApp } from './helpers/app.ts'
import { insertUser, makeConfig, makeService, makeUsersAdapter } from './helpers/fakes.ts'
import { protectedContext } from './helpers/protected_context.ts'
import { startWithBackendId, waitForDatabaseLockWait } from './helpers/lock_coordination.ts'
import { locksRows } from './helpers/dialect.ts'

test.group('accountKitSessionGuard', (group) => {
  const kit = useTestApp(group, { accountKitProvider: 'source' })
  const denied = new Set<UserId>()
  let broken = false
  let checkAccess: (() => Promise<boolean>) | undefined
  group.each.setup(() => {
    denied.clear()
    broken = false
    checkAccess = undefined
  })

  group.setup(() => {
    kit.app.config.set(
      'account_kit',
      defineConfig(
        makeConfig({
          users: makeUsersAdapter(kit.db, kit.hash),
          enabled: ['sessionManagement', 'emailVerification', 'emailPasswordManagement'],
          authentication: {
            strategy: 'session',
            guard: 'web',
            canAccess: async (user) => {
              if (broken) throw new Error('access check failed')
              if (checkAccess) return checkAccess()
              return !denied.has(user.id)
            },
          },
        })
      )
    )
  })

  const guardUser = (user: AccountUser) => ({ getId: () => user.id, getOriginal: () => user })
  const provider = {
    [symbols.PROVIDER_REAL_USER]: undefined as unknown as AccountUser,
    createUserForGuard: async (user: AccountUser) => guardUser(user),
    async findById(id: string | number | BigInt) {
      const user = await makeUsersAdapter(kit.db, kit.hash).findById(Number(id))
      return user ? guardUser(user) : null
    },
  }

  /** A request whose session holds `data`, with `ctx.auth` over the guard. */
  async function request(
    data: Record<string, unknown>,
    http = fakeManagedHttp().context(),
    name = 'web',
    app = kit.app
  ) {
    const factory = await accountKitSessionGuard({ provider }).resolver(name, app)
    const { context, config } = await protectedContext()
    const values = new Map(Object.entries(data))
    const session = {
      config,
      sessionId: 'session-id',
      get: (key: string) => values.get(key),
      put: (key: string, value: unknown) => values.set(key, value),
      forget: (key: string) => values.delete(key),
      regenerate() {},
      clear: () => values.clear(),
    }
    const ctx = Object.assign(context as object, {
      ...http,
      request: Object.assign(http.request, { csrfToken: 'csrf', encryptedCookie: () => undefined }),
      response: Object.assign(http.response, { clearCookie() {} }),
      session,
    }) as never
    const auth = new Authenticator(ctx, { default: 'web', guards: { web: factory } })
    Object.assign(ctx, { auth })
    return { auth, guard: auth.use('web'), values, ctx, session }
  }

  async function signedIn() {
    const user = await insertUser(kit, { email: 'diana.prince@example.test' })
    const { guard } = await request({})
    const { session } = await guard.authenticateAsClient(user)
    return { user, session: session! }
  }

  test('a live handle and revision authenticate and set auth.user', async ({ assert }) => {
    const { user, session } = await signedIn()
    assert.deepEqual(Object.keys(session).sort(), [
      'accountKitRevision',
      'accountKitSession',
      'auth_web',
    ])
    assert.lengthOf(await kit.db.from('account_sessions').where('user_id', user.id), 1)
    const { auth, guard } = await request(session)
    await auth.authenticateUsing(['web'])
    assert.equal(auth.user?.id, user.id)
    assert.equal(guard.user?.id, user.id)
    assert.equal(guard.driverName, 'session')
  })

  test('concurrent callers and auth events observe only the verified session verdict')
    .with([true, false])
    .run(async ({ assert }, allowed) => {
      const { user, session } = await signedIn()
      const { auth, guard } = await request(session)
      const emitter = (await kit.app.container.make('emitter')) as unknown as Pick<
        Emitter<SessionGuardEvents<AccountUser>>,
        'on' | 'off'
      >
      const successfulUsers: AccountUser[] = []
      const recordSuccess = (
        event: SessionGuardEvents<AccountUser>['session_auth:authentication_succeeded']
      ) => {
        successfulUsers.push(event.user)
      }
      emitter.on('session_auth:authentication_succeeded', recordSuccess)
      const entered = Promise.withResolvers<void>()
      const verdict = Promise.withResolvers<boolean>()
      let accessChecks = 0
      checkAccess = async () => {
        accessChecks++
        entered.resolve()
        return verdict.promise
      }

      const first = guard.authenticate()
      try {
        await entered.promise
        const second = guard.authenticate()
        const check = guard.check()
        const pending = Promise.allSettled([first, second, check])

        assert.isUndefined(auth.user)
        assert.isUndefined(guard.user)
        assert.isFalse(guard.isAuthenticated)
        assert.throws(() => guard.getUserOrFail(), errors.E_UNAUTHORIZED_ACCESS)
        assert.isEmpty(successfulUsers)

        verdict.resolve(allowed)
        const results = await pending
        assert.equal(accessChecks, 1)
        if (allowed) {
          assert.deepEqual(results, [
            { status: 'fulfilled', value: user },
            { status: 'fulfilled', value: user },
            { status: 'fulfilled', value: true },
          ])
          assert.deepEqual(successfulUsers, [user])
        } else {
          for (const result of results.slice(0, 2)) {
            assert.equal(result.status, 'rejected')
            if (result.status === 'rejected') {
              assert.instanceOf(result.reason, errors.E_UNAUTHORIZED_ACCESS)
            }
          }
          assert.deepEqual(results[2], { status: 'fulfilled', value: false })
          assert.isEmpty(successfulUsers)
        }
      } finally {
        verdict.resolve(allowed)
        await Promise.allSettled([first])
        emitter.off('session_auth:authentication_succeeded', recordSuccess)
      }
    })

  test('a revoked handle, a changed revision or a missing handle fails', async ({ assert }) => {
    const { user, session } = await signedIn()
    for (const changed of [
      { ...session, accountKitRevision: 'stale' },
      { ...session, accountKitSession: undefined },
      { ...session, accountKitRevision: undefined },
    ]) {
      const { guard } = await request(changed)
      await assert.rejects(() => guard.authenticate(), errors.E_UNAUTHORIZED_ACCESS)
      assert.isUndefined(guard.user)
      // A second call keeps the failed attempt instead of looking the session up again.
      await assert.rejects(() => guard.authenticate(), errors.E_UNAUTHORIZED_ACCESS)
    }
    await kit.db.from('account_sessions').where('user_id', user.id).delete()
    const { guard } = await request(session)
    await assert.rejects(() => guard.authenticate(), errors.E_UNAUTHORIZED_ACCESS)
  })

  test('administrative revocation makes the next request fail and accepts a new sign-in', async ({
    assert,
  }) => {
    const { user, session } = await signedIn()
    const account = await kit.app.container.make('account_kit.manager')
    assert.deepEqual(await account.authentication.sessions.revokeAllForUser({ userId: user.id }), {
      revokedCount: 1,
    })
    const revoked = await request(session)
    await assert.rejects(
      () => revoked.auth.authenticateUsing(['web']),
      errors.E_UNAUTHORIZED_ACCESS
    )

    const signIn = await request({})
    const client = await signIn.guard.authenticateAsClient(user)
    const newRequest = await request(client.session!)
    await newRequest.auth.authenticateUsing(['web'])
    assert.equal(newRequest.auth.user?.id, user.id)
  })

  test(
    'a fixed-seed credential lifecycle invalidates its old session after each operation (seed {$self})'
  )
    .with([0x5eed_2026, 0x1bad_b002, 0xdec0_de01])
    .run(async ({ assert }, seed) => {
      const transitions = new Set<string>()

      let state = seed
      const user = await insertUser(kit, { email: `session-seed-${seed}@example.test` })
      const account = await kit.app.container.make('account_kit.manager')
      let password = 'password123'
      const sessions: Record<string, unknown>[] = []
      for (let step = 0; step < 6; step++) {
        const current = await provider.findById(user.id)
        if (!current) throw new Error('Missing test account')
        const { guard } = await request({})
        const { session } = await guard.authenticateAsClient(current.getOriginal())
        const live = await request(session!)
        await live.auth.authenticateUsing(['web'])
        assert.equal(live.auth.user?.id, user.id)
        sessions.push(session!)
        const rows = () => kit.db.from('account_sessions').where('user_id', user.id)
        assert.lengthOf(await rows(), 1)

        state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0
        if (state >>> 31) {
          const newPassword = `changedPassword123-${step}`
          await account.emailPasswordManagement.changePassword({
            actorId: user.id,
            currentPassword: password,
            newPassword,
          })
          password = newPassword
          transitions.add('password-change')
        } else {
          await account.authentication.sessions.revokeAllForUser({ userId: user.id })
          transitions.add('revoke-all')
        }
        const message = `seed ${seed}, step ${step}`
        for (const previous of sessions) {
          const stale = await request(previous)
          const error = await stale.auth.authenticateUsing(['web']).catch((caught) => caught)
          assert.instanceOf(error, errors.E_UNAUTHORIZED_ACCESS, message)
          assert.equal(error.status, 401, message)
          assert.equal(error.code, 'E_UNAUTHORIZED_ACCESS', message)
        }
        assert.lengthOf(await rows(), 0, message)
        const stored = await kit.db.from('users').where('id', user.id).first()
        assert.isTrue(await kit.hash.verify(stored.password, password), message)
      }
      assert.sameMembers([...transitions], ['password-change', 'revoke-all'])
    })

  test('{$self} waits for an in-flight authenticated read')
    .with(['password-change', 'revoke-all'] as const)
    .run(async ({ assert }, operation) => {
      const { user, session } = await signedIn()
      const account = await kit.app.container.make('account_kit.manager')
      const entered = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      checkAccess = async () => {
        entered.resolve()
        await release.promise
        return true
      }

      const auth = startWithBackendId(kit, async () => {
        const pending = await request(session)
        await pending.auth.authenticateUsing(['web'])
        return pending
      })
      const authenticated = auth.operation
      let writing: Promise<unknown> | undefined
      try {
        await Promise.race([
          entered.promise,
          authenticated.then(() => assert.fail('Authentication bypassed the access check')),
        ])
        const mutation = startWithBackendId<unknown>(kit, () =>
          operation === 'password-change'
            ? account.emailPasswordManagement.changePassword({
                actorId: user.id,
                currentPassword: 'password123',
                newPassword: 'changedPassword123',
              })
            : account.authentication.sessions.revokeAllForUser({ userId: user.id })
        )
        writing = mutation.operation
        const [authBackendId, mutationBackendId] = await Promise.all([
          auth.backendId,
          mutation.backendId,
        ])
        await waitForDatabaseLockWait(kit, assert, mutationBackendId, authBackendId, 'users')
        release.resolve()
        const [pending] = await Promise.all([authenticated, writing])
        assert.equal(pending.auth.user?.id, user.id)
      } finally {
        release.resolve()
        checkAccess = undefined
        await Promise.allSettled([authenticated, writing])
      }

      const stale = await request(session)
      await assert.rejects(
        () => stale.auth.authenticateUsing(['web']),
        errors.E_UNAUTHORIZED_ACCESS
      )
      assert.lengthOf(await kit.db.from('account_sessions').where('user_id', user.id), 0)
    })
    .skip(!locksRows)
    .timeout(20_000)

  test('managed logout clears a stale native session while anonymous requests stay unauthenticated', async ({
    assert,
  }) => {
    const user = await insertUser(kit, { email: 'diana.prince@example.test' })
    const client = await request({})
    const { session } = await client.guard.authenticateAsClient(user)
    const account = await kit.app.container.make('account_kit.manager')
    const { router, routes, context } = fakeManagedHttp()
    new ManagedRoutes().register(router, {
      prefix: '/api/v1',
      kit: async () => account,
      enabled: ['authentication'],
      guard: createManagedGuard({
        strategy: 'session',
        name: 'web',
        loadUser: async () => ({
          findOrFail: async () => {
            throw new Error('logout must not establish a session')
          },
        }),
      }),
    })
    const logout = routes.get('POST /api/v1/account/logout')! as (
      ctx: ReturnType<typeof context>
    ) => Promise<{ status: number; body?: { errors: { code: string }[] } }>
    assert.deepEqual(await account.authentication.sessions.revokeAllForUser({ userId: user.id }), {
      revokedCount: 1,
    })
    const stale = await request(session!, context())
    const { ctx } = stale
    const anonymous = await request({}, context())
    const invalid = await logout(anonymous.ctx)
    assert.equal(invalid.body?.errors[0].code, 'E_INVALID_CREDENTIALS')
    assert.propertyVal(invalid, 'status', 401)

    let regenerated = 0
    Object.assign(stale.session, { regenerate: () => regenerated++ })
    const emitter = (await kit.app.container.make('emitter')) as unknown as Pick<
      Emitter<SessionGuardEvents<AccountUser>>,
      'on' | 'off'
    >
    let failures = 0
    const recordFailure = () => void failures++
    emitter.on('session_auth:authentication_failed', recordFailure)
    try {
      assert.deepEqual(await logout(ctx), { status: 204 })
      assert.isTrue(stale.guard.isLoggedOut)
      const seen = failures
      // The signed-out guard fails through `@adonisjs/auth` without a second failure event.
      await assert.rejects(
        () => stale.guard.authenticate(),
        errors.E_UNAUTHORIZED_ACCESS,
        'Invalid or expired user session'
      )
      assert.isFalse(await stale.guard.check())
      assert.isTrue(stale.guard.isLoggedOut)
      assert.equal(failures, seen)
    } finally {
      emitter.off('session_auth:authentication_failed', recordFailure)
    }
    assert.equal(stale.values.size, 0)
    assert.equal(regenerated, 1)

    const cleared = await request(Object.fromEntries(stale.values), context())
    const repeat = await logout(cleared.ctx)
    assert.propertyVal(repeat, 'status', 401)
    assert.equal(repeat.body?.errors[0].code, 'E_INVALID_CREDENTIALS')
  })

  test('with the capability turned off a revoked handle still fails and a live one passes', async ({
    assert,
  }) => {
    const { user, session: kept } = await signedIn()
    const second = await request({})
    const { session: revoked } = await second.guard.authenticateAsClient(user)
    const tracked = await kit.app.container.make('account_kit.manager')
    const current = (session: Record<string, unknown>) => ({
      userId: user.id,
      revision: null,
      sessionHandle: session.accountKitSession as string,
    })
    assert.deepEqual(
      await tracked.authentication.sessions.revokeOthers({ current: current(kept) }),
      {
        count: 1,
      }
    )
    const { account } = makeService(kit, { authentication: { strategy: 'session', guard: 'web' } })
    const untracked = Object.create(kit.app, {
      container: {
        value: Object.create(kit.app.container, {
          make: {
            value: (key: unknown) =>
              key === 'account_kit.manager' ? account : kit.app.container.make(key as never),
          },
        }),
      },
    }) as typeof kit.app
    const stale = await request(revoked!, undefined, 'web', untracked)
    await assert.rejects(() => stale.auth.authenticateUsing(['web']), errors.E_UNAUTHORIZED_ACCESS)
    const live = await request(kept, undefined, 'web', untracked)
    await live.auth.authenticateUsing(['web'])
    assert.equal(live.auth.user?.id, user.id)
  })

  test('administrative revocation also ends an untracked browser session', async ({ assert }) => {
    const user = await insertUser(kit)
    const { account: untracked } = makeService(kit, {
      authentication: { strategy: 'session', guard: 'web' },
    })
    const current = { userId: user.id, revision: null }
    await untracked.authentication.current(current)

    const account = await kit.app.container.make('account_kit.manager')
    assert.deepEqual(await account.authentication.sessions.revokeAllForUser({ userId: user.id }), {
      revokedCount: 0,
    })
    await assert.rejects(
      () => untracked.authentication.current(current),
      E_ACCOUNT_KIT_INVALID_SESSION
    )
  })

  test('a transient kit check retries on the same request without caching a refusal', async ({
    assert,
  }) => {
    const { user, session } = await signedIn()
    const { auth, guard } = await request(session)
    broken = true
    await assert.rejects(() => guard.authenticate(), 'access check failed')
    assert.isUndefined(guard.user)
    assert.isFalse(auth.isAuthenticated)
    await assert.rejects(() => guard.check(), 'access check failed')
    broken = false
    assert.deepEqual(await guard.authenticate(), user)
    assert.isTrue(guard.isAuthenticated)
  })

  test('authenticateAsClient refuses an account canAccess refuses', async ({ assert }) => {
    const user = await insertUser(kit)
    denied.add(user.id)
    const { guard } = await request({})
    await assert.rejects(() => guard.authenticateAsClient(user), E_INVALID_CREDENTIALS)
    assert.lengthOf(await kit.db.from('account_sessions').where('user_id', user.id), 0)
  })

  test('authenticateAsClient and revokeCredential refuse a guard other than the configured one', async ({
    assert,
  }) => {
    const user = await insertUser(kit)
    const expected = 'account_kit: expected web session guard'
    const misnamed = await request({}, fakeManagedHttp().context(), 'session')
    await assert.rejects(() => misnamed.guard.authenticateAsClient(user), expected)
    assert.lengthOf(await kit.db.from('account_sessions').where('user_id', user.id), 0)

    const { user: signedUser, session } = await signedIn()
    const signed = await request(session)
    const current = await signed.guard.current()
    const account = await kit.app.container.make('account_kit.manager')
    let terminated = 0
    await assert.rejects(
      () =>
        account.authentication.revokeCredential(
          { strategy: 'session', name: 'session', terminate: async () => void terminated++ },
          undefined,
          current
        ),
      expected
    )
    assert.equal(terminated, 0)
    assert.lengthOf(await kit.db.from('account_sessions').where('user_id', signedUser.id), 1)
    // A bare guard carries nothing to check and still revokes, as before.
    await account.authentication.revokeCredential(
      { terminate: async () => void terminated++ },
      undefined,
      current
    )
    assert.equal(terminated, 1)
    assert.lengthOf(await kit.db.from('account_sessions').where('user_id', signedUser.id), 0)

    const config = kit.app.config.get('account_kit')
    kit.app.config.set(
      'account_kit',
      defineConfig(
        makeConfig({
          users: makeUsersAdapter(kit.db, kit.hash),
          enabled: ['sessionManagement'],
          authentication: { strategy: 'access_tokens', guard: 'web' },
        })
      )
    )
    try {
      const tokens = await request({})
      await assert.rejects(
        () => tokens.guard.authenticateAsClient(user),
        'account_kit: expected web access_tokens guard'
      )
    } finally {
      kit.app.config.set('account_kit', config)
    }
    assert.lengthOf(await kit.db.from('account_sessions').where('user_id', user.id), 0)
  })

  test('current and forRequest are the managed adapter for the guard context', async ({
    assert,
  }) => {
    const { user, session } = await signedIn()
    const { guard, values } = await request(session)
    assert.deepEqual(await guard.current(), {
      userId: user.id,
      revision: null,
      sessionHandle: session.accountKitSession as string,
    })
    const adapter = guard.forRequest()
    assert.equal(adapter.strategy, 'session')
    assert.equal(adapter.name, 'web')
    if (adapter.strategy !== 'session') return
    assert.equal(adapter.previousHandle?.(), session.accountKitSession)
    await adapter.establish(user.id, 'next', 'handle')
    assert.equal(values.get('accountKitRevision'), 'next')
    assert.equal(values.get('auth_web'), user.id)
    await adapter.establish(user.id, null)
    assert.isFalse(values.has('accountKitSession'))
    await assert.rejects(() => adapter.establish(999999, null), E_ACCOUNT_KIT_INVALID_SESSION)
  })

  test('direct login and logout refuse to bypass Account Kit tracking', async ({ assert }) => {
    const { user, session } = await signedIn()
    const anonymous = await request({})
    await assert.rejects(() => anonymous.guard.login(user), /Use Account Kit authentication/)
    assert.equal(anonymous.values.size, 0)
    const signed = await request(session)
    await signed.guard.authenticate()
    await assert.rejects(() => signed.guard.logout(), /Use Account Kit authentication/)
    assert.isTrue(signed.guard.isAuthenticated)
    assert.deepEqual(Object.fromEntries(signed.values), session)
    assert.lengthOf(await kit.db.from('account_sessions').where('user_id', user.id), 1)
  })

  test('a fresh native managed request checks access exactly once', async ({ assert }) => {
    const { user, session } = await signedIn()
    const account = await kit.app.container.make('account_kit.manager')
    const { router, routes, context } = fakeManagedHttp()
    new ManagedRoutes().register(router, {
      prefix: '/api/v1',
      kit: async () => account,
      enabled: ['authentication'],
      guard: createManagedGuard({
        strategy: 'session',
        name: 'web',
        loadUser: async () => ({ findOrFail: async () => user }),
      }),
    })
    let checked = 0
    checkAccess = async () => {
      checked++
      return true
    }
    const managedRequest = await request(session, context())
    const profile = routes.get('GET /api/v1/account/profile')!
    assert.propertyVal(await profile(managedRequest.ctx), 'status', 200)
    assert.equal(checked, 1)
    assert.equal(managedRequest.auth.user?.id, user.id)
  })

  test('the factory builds from a frozen empty context without touching it', async ({ assert }) => {
    const factory = await accountKitSessionGuard({
      provider: configProvider.create(async () => provider),
    }).resolver('web', kit.app)
    const guard = factory(Object.freeze({}) as never)
    assert.equal(guard.driverName, 'session')
  })
})
