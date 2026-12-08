import { authApiClient } from '@adonisjs/auth/plugins/api_client'
import { symbols, type Authenticator } from '@adonisjs/auth'
import type { SessionData } from '@adonisjs/session/types'
import { ApiClient, ApiRequest } from '@japa/api-client'
import { test } from '@japa/runner'
import { defineConfig } from '../src/config.ts'
import type { AccountKitSessionGuard } from '../src/auth/session_guard.ts'
import type { AccountUser } from '../src/types.ts'
import { useTestApp } from './helpers/app.ts'
import { insertUser, makeConfig, makeUsersAdapter } from './helpers/fakes.ts'
import { serveSessionApp } from './helpers/session_http_server.ts'

declare module '@japa/api-client' {
  interface ApiRequest {
    withSession(data: SessionData): this
  }
}

// `loginAs` from `@adonisjs/auth`'s Japa plugin, through a real HTTP server, into the guard.
test.group('accountKitSessionGuard with loginAs', (group) => {
  const kit = useTestApp(group, { accountKitProvider: 'source' })
  let closeServer = async () => {}
  let baseUrl: string
  let sessionCookie: { name: string; value: string }
  let storedSession: () => unknown

  group.setup(async () => {
    const { app } = kit
    const guardUser = (user: AccountUser) => ({ getId: () => user.id, getOriginal: () => user })
    const provider = {
      [symbols.PROVIDER_REAL_USER]: undefined as unknown as AccountUser,
      createUserForGuard: async (user: AccountUser) => guardUser(user),
      async findById(id: string | number | BigInt) {
        const user = await makeUsersAdapter(kit.db, kit.hash).findById(Number(id))
        return user ? guardUser(user) : null
      },
    }
    app.config.set(
      'account_kit',
      defineConfig(
        makeConfig({
          users: makeUsersAdapter(kit.db, kit.hash),
          enabled: ['sessionManagement'],
          authentication: { strategy: 'session', guard: 'web', canAccess: async () => true },
        })
      )
    )
    const server = await serveSessionApp(kit, provider, (router) => {
      router.get('/me', async (ctx) => {
        const { auth } = ctx as typeof ctx & { auth: Authenticator<never> }
        await auth.authenticateUsing(['web'])
        return { id: (auth.user as AccountUser).id }
      })
      router.post('/logout', async (ctx) => {
        const { auth } = ctx as typeof ctx & {
          auth: { use(name: 'web'): AccountKitSessionGuard<typeof provider> }
        }
        const guard = auth.use('web')
        const current = await guard.current()
        const accountKit = await app.container.make('account_kit.manager')
        await accountKit.authentication.revokeCredential(guard.forRequest(), undefined, current)
        return ctx.response.noContent()
      })
    })
    baseUrl = server.baseUrl
    closeServer = server.close

    // `sessionApiClient` imports `@japa/plugin-adonisjs`, which this package does not install.
    // This `withSession` does its part for `loginAs`: store the data, send the signed cookie.
    ApiRequest.macro('withSession', function (this: ApiRequest, data: SessionData) {
      const stored = server.session(data)
      storedSession = stored.read
      sessionCookie = { name: stored.name, value: stored.value }
      return this.cookie(stored.name, stored.value)
    })
    await authApiClient(app)({} as never)
  })

  group.teardown(async () => {
    ApiClient.clearSetupHooks().clearTeardownHooks().clearRequestHandlers()
    await closeServer()
  })

  test('loginAs signs in through the guard and the registry', async ({ assert }) => {
    const user = await insertUser(kit)
    // `loginAs` takes the default guard's arguments; this package declares no `Authenticators`.
    const request = new ApiClient(baseUrl, assert).get('/me') as ApiRequest & {
      loginAs(user: AccountUser): ApiRequest
    }
    const response = await request.loginAs(user)
    assert.equal(response.status(), 200, response.text())
    assert.deepEqual(response.body(), { id: user.id })
    assert.lengthOf(await kit.db.from('account_sessions').where('user_id', user.id), 1)
  })

  test('the request adapter logs out the browser session and removes its registry row', async ({
    assert,
  }) => {
    const user = await insertUser(kit)
    const client = new ApiClient(baseUrl, assert)
    const request = client.get('/me') as ApiRequest & { loginAs(user: AccountUser): ApiRequest }
    const signedIn = await request.loginAs(user)
    assert.equal(signedIn.status(), 200, signedIn.text())
    assert.property(await storedSession(), 'accountKitSession')
    assert.lengthOf(await kit.db.from('account_sessions').where('user_id', user.id), 1)

    const signedOut = await client.post('/logout').cookie(sessionCookie.name, sessionCookie.value)
    assert.equal(signedOut.status(), 204, signedOut.text())
    assert.isNull(await storedSession())
    assert.lengthOf(await kit.db.from('account_sessions').where('user_id', user.id), 0)

    const replay = await client.get('/me').cookie(sessionCookie.name, sessionCookie.value)
    assert.equal(replay.status(), 401, replay.text())
  })
})
