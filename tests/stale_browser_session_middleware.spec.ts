import { Authenticator, symbols } from '@adonisjs/auth'
import { sessionGuard } from '@adonisjs/auth/session'
import { RuntimeException } from '@adonisjs/core/exceptions'
import type { HttpContext } from '@adonisjs/core/http'
import { test } from '@japa/runner'
import { AccountKitFakes } from '../src/account_kit_fakes.ts'
import { accountKitSessionGuard, type AccountKitSessionGuard } from '../src/auth/session_guard.ts'
import { defineConfig } from '../src/config.ts'
import StaleBrowserSessionMiddleware from '../src/http/stale_browser_session_middleware.ts'
import type { AccountUser, UserId } from '../src/types.ts'
import { useTestApp } from './helpers/app.ts'
import { insertUser, makeConfig, makeUsersAdapter } from './helpers/fakes.ts'
import { fakeManagedHttp } from './helpers/managed_http_fakes.ts'
import { protectedContext } from './helpers/protected_context.ts'
import { serveSessionApp } from './helpers/session_http_server.ts'

test.group('StaleBrowserSessionMiddleware', (group) => {
  const kit = useTestApp(group, { accountKitProvider: 'source' })
  const sessionConfig = (authentication: { strategy: 'session' | 'access_tokens' }) =>
    defineConfig(
      makeConfig({
        users: makeUsersAdapter(kit.db, kit.hash),
        enabled: ['sessionManagement'],
        authentication: { ...authentication, guard: 'web' },
      })
    )

  const guardUser = (user: AccountUser) => ({ getId: () => user.id, getOriginal: () => user })
  const provider = {
    [symbols.PROVIDER_REAL_USER]: undefined as unknown as AccountUser,
    createUserForGuard: async (user: AccountUser) => guardUser(user),
    async findById(id: string | number | BigInt) {
      const user = await makeUsersAdapter(kit.db, kit.hash).findById(Number(id))
      return user ? guardUser(user) : null
    },
  }

  let server: Awaited<ReturnType<typeof serveSessionApp>>
  group.setup(async () => {
    kit.app.config.set('account_kit', sessionConfig({ strategy: 'session' }))
    server = await serveSessionApp(kit, provider, (router) => {
      // Mounted as the README shows: router middleware after the server's auth middleware.
      router.use([() => import('../src/http/stale_browser_session_middleware.ts')])
      router.get('/ping', async () => ({ ok: true }))
    })
    return () => server.close()
  })

  /** A request whose session holds `data`, with `ctx.auth` over `guards.web`. */
  async function request(
    data: Record<string, unknown>,
    web: { resolver(name: string, app: typeof kit.app): Promise<unknown> } = accountKitSessionGuard(
      { provider }
    )
  ) {
    const http = fakeManagedHttp().context()
    const { context, config } = await protectedContext()
    const values = new Map(Object.entries(data))
    const ctx = Object.assign(context as object, {
      ...http,
      request: Object.assign(http.request, { csrfToken: 'csrf', encryptedCookie: () => undefined }),
      response: Object.assign(http.response, { clearCookie() {} }),
      session: {
        config,
        sessionId: 'session-id',
        get: (key: string) => values.get(key),
        put: (key: string, value: unknown) => values.set(key, value),
        forget: (key: string) => values.delete(key),
        regenerate() {},
        clear: () => values.clear(),
      },
    }) as unknown as HttpContext
    const factory = await web.resolver('web', kit.app)
    const auth = new Authenticator(ctx, { default: 'web', guards: { web: factory as never } })
    Object.assign(ctx, { auth })
    const guard = auth.use('web') as unknown as AccountKitSessionGuard<typeof provider>
    return { ctx, values, guard }
  }

  async function signedIn() {
    const user = await insertUser(kit, { email: 'diana.prince@example.test' })
    const { guard } = await request({})
    const { session } = await guard.authenticateAsClient(user)
    return { user, session: session!, sessionKey: guard.sessionKeyName }
  }

  /** Sends `GET /ping` through the real server with a session holding `data`. */
  async function ping(data: Record<string, unknown>) {
    const stored = server.session(data as never)
    const response = await fetch(`${server.baseUrl}/ping`, {
      headers: { cookie: `${stored.name}=${stored.value}` },
    })
    return { response, stored: () => stored.read() as Record<string, unknown> | null }
  }

  test('over HTTP, a stale sign-in is revoked and the request still runs', async ({ assert }) => {
    const { user, session, sessionKey } = await signedIn()
    const { response, stored } = await ping({ ...session, accountKitRevision: 'stale' })
    assert.equal(response.status, 200, await response.clone().text())
    assert.deepEqual(await response.json(), { ok: true })
    assert.lengthOf(await sessionRows(user.id), 0)
    assert.notProperty(stored() ?? {}, sessionKey)
  })

  test('over HTTP, a live sign-in is kept', async ({ assert }) => {
    const { user, session, sessionKey } = await signedIn()
    const { response, stored } = await ping(session)
    assert.equal(response.status, 200, await response.clone().text())
    assert.lengthOf(await sessionRows(user.id), 1)
    assert.propertyVal(stored() ?? {}, sessionKey, session[sessionKey])
  })

  function trackNext() {
    const calls = { count: 0 }
    return { calls, next: async () => void calls.count++ }
  }

  const sessionRows = (userId: UserId) => kit.db.from('account_sessions').where('user_id', userId)

  test('a stale sign-in is revoked with its handle before next runs', async ({ assert }) => {
    const { user, session } = await signedIn()
    assert.lengthOf(await sessionRows(user.id), 1)
    const stale = await request({ ...session, accountKitRevision: 'stale' })
    const { calls, next } = trackNext()
    await new StaleBrowserSessionMiddleware().handle(stale.ctx, next)
    assert.equal(calls.count, 1)
    // The handle from previousHandle() named the sign-in row, so revocation deleted it.
    assert.lengthOf(await sessionRows(user.id), 0)
    assert.equal(stale.values.size, 0)
  })

  test('a live sign-in is kept', async ({ assert }) => {
    const { user, session } = await signedIn()
    const live = await request(session)
    const { calls, next } = trackNext()
    await new StaleBrowserSessionMiddleware().handle(live.ctx, next)
    assert.equal(calls.count, 1)
    assert.lengthOf(await sessionRows(user.id), 1)
    assert.deepEqual(Object.fromEntries(live.values), session)
  })

  test('a session without a sign-in is not checked', async ({ assert }) => {
    const anonymous = await request({})
    let checks = 0
    anonymous.guard.check = async () => {
      checks++
      return false
    }
    const { calls, next } = trackNext()
    await new StaleBrowserSessionMiddleware().handle(anonymous.ctx, next)
    assert.equal(checks, 0)
    assert.equal(calls.count, 1)
  })

  test('a stock sessionGuard is refused', async ({ assert }) => {
    const { calls, next } = trackNext()
    const stock = await request(
      {},
      sessionGuard({ useRememberMeTokens: false, provider: provider as never }) as never
    )
    await assert.rejects(
      () => new StaleBrowserSessionMiddleware().handle(stock.ctx, next),
      RuntimeException,
      /accountKitSessionGuard/
    )
    assert.equal(calls.count, 0)
  })

  test('a request without initialize_auth_middleware is refused', async ({ assert }) => {
    const { calls, next } = trackNext()
    const withoutAuth = await request({})
    Object.assign(withoutAuth.ctx, { auth: undefined })
    await assert.rejects(
      () => new StaleBrowserSessionMiddleware().handle(withoutAuth.ctx, next),
      RuntimeException,
      /initialize_auth_middleware/
    )
    assert.equal(calls.count, 0)
  })

  test('access token authentication is refused', async ({ assert, cleanup }) => {
    const { calls, next } = trackNext()
    const session = kit.app.config.get('account_kit')
    cleanup(() => kit.app.config.set('account_kit', session))
    kit.app.config.set('account_kit', sessionConfig({ strategy: 'access_tokens' }))
    const tokens = await request({})
    await assert.rejects(
      () => new StaleBrowserSessionMiddleware().handle(tokens.ctx, next),
      RuntimeException,
      /accountKitSessionGuard/
    )
    assert.equal(calls.count, 0)
  })

  test('an error from the check propagates', async ({ assert }) => {
    const { session } = await signedIn()
    const { calls, next } = trackNext()
    const failingCheck = await request(session)
    failingCheck.guard.check = async () => {
      throw new Error('database unavailable')
    }
    await assert.rejects(
      () => new StaleBrowserSessionMiddleware().handle(failingCheck.ctx, next),
      'database unavailable'
    )
    assert.equal(calls.count, 0)
  })

  test('an error from the revocation propagates', async ({ assert, cleanup }) => {
    const { user, session } = await signedIn()
    const { calls, next } = trackNext()
    const failingRevoke = await request({ ...session, accountKitRevision: 'stale' })
    const fakes = await kit.app.container.make(AccountKitFakes)
    const fake = fakes.install({
      authentication: {
        revokeCredential: async () => {
          throw new Error('lock timeout')
        },
      },
    })
    cleanup(() => fake.restore())
    await assert.rejects(
      () => new StaleBrowserSessionMiddleware().handle(failingRevoke.ctx, next),
      'lock timeout'
    )
    assert.equal(calls.count, 0)
    assert.lengthOf(await sessionRows(user.id), 1)
  })
})
