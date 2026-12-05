import { test } from '@japa/runner'
import { configProvider } from '@adonisjs/core'
import { defineConfig, Session } from '@adonisjs/session'
import type { ResolvedSessionConfig } from '@adonisjs/session/types'
import { ManagedRoutes } from '../src/http/route_registration.ts'
import { deriveClientChallenge } from '../src/magic_link.ts'
import { hashToken } from '../src/tokens.ts'
import type { AccountKitConfig, UserId } from '../src/types.ts'
import { useTestApp } from './helpers/app.ts'
import { insertUser, makeService, tokenFrom } from './helpers/fakes.ts'
import { fakeManagedHttp, sessionStore, stubGuard } from './helpers/managed_http_fakes.ts'

type Validator = { validate(data: unknown): Promise<unknown> }

test.group('managed magic-link routes', (group) => {
  const kit = useTestApp(group)

  function mount(strategy: 'session' | 'access_tokens', overrides: Partial<AccountKitConfig> = {}) {
    const service = makeService(kit, {
      enabled: ['magicLinkLogin'],
      authentication: { guard: strategy === 'session' ? 'web' : 'api', strategy },
      minRequestMs: 0,
      ...overrides,
    })
    const established: unknown[] = []
    const guard = stubGuard<string>({
      strategy,
      forRequest: () =>
        ({
          strategy,
          name: strategy === 'session' ? 'web' : 'api',
          establish: async (id: UserId, ...rest: unknown[]) => {
            established.push([id, ...rest])
            return `credential:${id}`
          },
          terminate: async () => {},
        }) as never,
      current: async () => {
        throw new Error('public routes never read the current account')
      },
      publicCredential: (credential: string) => `public:${credential}`,
    })
    const { router, routes, context } = fakeManagedHttp()
    new ManagedRoutes().register(router, {
      prefix: '/api/v1',
      kit: async () => service.account,
      guard,
      enabled: ['magicLinkLogin'],
    })
    const store = sessionStore()
    const call = async (
      key: string,
      body: Record<string, unknown> = {},
      options: {
        token?: string
        session?: ReturnType<typeof sessionStore> | Session
        csrf?: boolean
      } = {}
    ) => {
      const ctx = context()
      const requestBody = options.token === undefined ? body : { token: options.token, ...body }
      ctx.containerResolver = kit.app.container.createResolver()
      Object.assign(ctx.request, {
        body: () => requestBody,
        validateUsing: (validator: Validator, validateOptions?: { data?: unknown }) =>
          validator.validate(validateOptions?.data ?? requestBody),
        ...(strategy === 'session' && options.csrf !== false ? { csrfToken: 'csrf' } : {}),
      })
      if (strategy === 'session')
        (ctx as unknown as { session: unknown }).session = options.session ?? store
      const output = (await routes.get(key)!(ctx)) as { status: number; body?: any }
      return { ...output, headers: ctx.headers }
    }
    const linkToken = () =>
      tokenFrom(service.recorder.calls.findLast((c) => c.method === 'magicLinkProvision')!.args[1])
    return { service, established, call, store, linkToken, context }
  }

  const generic = { message: 'If the account exists, a sign-in link will be sent.' }

  test('session guards keep the verifier server-side and sign in from the same session', async ({
    assert,
  }) => {
    const user = await insertUser(kit)
    const { call, store, established, linkToken } = mount('session')
    const requested = await call('POST /api/v1/auth/magic-link', { email: user.email })
    assert.deepEqual(requested, { status: 202, body: generic, headers: {} })
    const verifier = (store.values.get('accountKit.magicLink.verifier') as { verifier: string })
      .verifier
    assert.match(verifier, /^[\w-]{43}$/)
    const row = await kit.db.from('login_link_tokens').first()
    assert.equal(row.client_challenge, deriveClientChallenge(verifier))
    assert.equal(row.hash, hashToken(linkToken()))

    const done = await call('POST /api/v1/auth/magic-link/complete', {}, { token: linkToken() })
    assert.equal(done.status, 200)
    assert.deepEqual(Object.keys(done.body), ['account'])
    assert.equal(done.body.account.id, user.id)
    assert.notProperty(done.body.account, 'password')
    assert.deepEqual(established, [[user.id, null]])
    assert.propertyVal(store.get('accountKit.magicLink.verifier'), 'version', 2)
    assert.equal(done.headers['Cache-Control'], 'no-store')
  })

  test('a session without the verifier cannot use the link and does not consume it', async ({
    assert,
  }) => {
    const user = await insertUser(kit)
    const { call, service, linkToken, store } = mount('session')
    await call('POST /api/v1/auth/magic-link', { email: user.email })
    const token = linkToken()
    for (const body of [
      {},
      {
        verifier: (store.values.get('accountKit.magicLink.verifier') as { verifier: string })
          .verifier,
      },
    ]) {
      const other = await call('POST /api/v1/auth/magic-link/complete', body, {
        token,
        session: sessionStore(),
      })
      assert.equal(other.status, 400)
      assert.deepEqual(other.body, {
        errors: [
          { code: 'E_ACCOUNT_KIT_INVALID_MAGIC_LINK', message: 'This link is invalid or expired.' },
        ],
      })
    }
    assert.isTrue(await service.account.magicLink.inspect({ token }))
  })

  test('overlapping accounts and an unknown address retain the browser binding', async ({
    assert,
  }) => {
    const first = await insertUser(kit)
    const second = await insertUser(kit, { email: 'second@example.test' })
    const { call, store, service, linkToken, established } = mount('session')
    const a = await call('POST /api/v1/auth/magic-link', { email: first.email })
    const firstToken = linkToken()
    const unknown = await call('POST /api/v1/auth/magic-link', { email: 'unknown@example.test' })
    const b = await call('POST /api/v1/auth/magic-link', { email: second.email })
    const secondToken = linkToken()
    assert.deepEqual(a, unknown)
    assert.deepEqual(a, b)
    const completion1 = await call(
      'POST /api/v1/auth/magic-link/complete',
      {},
      { token: secondToken }
    )
    assert.equal(completion1.status, 200)
    const completion2 = await call(
      'POST /api/v1/auth/magic-link/complete',
      {},
      { token: secondToken }
    )
    assert.equal(completion2.status, 400)
    assert.isTrue(await service.account.magicLink.inspect({ token: firstToken }))
    const completion3 = await call(
      'POST /api/v1/auth/magic-link/complete',
      {},
      { token: firstToken }
    )
    assert.equal(completion3.status, 200)
    assert.deepEqual(established, [
      [second.id, null],
      [first.id, null],
    ])
    assert.notProperty(store.get('accountKit.magicLink.verifier'), 'outstanding')
  })

  async function nativeSessionFactory(
    context: ReturnType<typeof fakeManagedHttp>['context'],
    scenario: string
  ) {
    const config = await configProvider.resolve<ResolvedSessionConfig>(
      kit.app,
      defineConfig({ enabled: true, cookieName: 'session', age: '2h', store: 'memory', stores: {} })
    )
    if (!config) throw new Error('Session config did not resolve')
    const emitter = await kit.app.container.make('emitter')
    const sessionId = `account-kit-concurrent-magic-link-${scenario}`
    async function openSession() {
      const ctx = context()
      Object.assign(ctx.request, { cookie: () => sessionId })
      Object.assign(ctx.response, { cookie: () => {} })
      const session = new Session(config!, config!.stores.memory, emitter, ctx)
      await session.initiate(false)
      return session
    }
    return openSession
  }

  test('overlapping requests with separate native session snapshots keep both issued links usable', async ({
    assert,
  }) => {
    const first = await insertUser(kit, { email: 'diana.prince@example.test' })
    const second = await insertUser(kit, { email: 'jessica.drew@example.test' })
    const { call, service, context, established } = mount('session')
    const openSession = await nativeSessionFactory(context, 'parallel')
    const a = await openSession()
    const b = await openSession()
    assert.notStrictEqual(a, b)
    assert.equal(a.sessionId, b.sessionId)
    assert.isUndefined(a.get('accountKit.magicLink.verifier'))
    assert.isUndefined(b.get('accountKit.magicLink.verifier'))

    const responses = await Promise.all([
      call('POST /api/v1/auth/magic-link', { email: first.email }, { session: a }),
      call('POST /api/v1/auth/magic-link', { email: second.email }, { session: b }),
    ])
    assert.deepEqual(
      responses.map(({ status }) => status),
      [202, 202]
    )
    // Persist both independent snapshots in the same store, with the second write winning.
    await a.commit()
    await b.commit()
    const tokens = service.recorder.calls
      .filter(({ method }) => method === 'magicLinkProvision')
      .map(({ args }) => tokenFrom(args[1]))
    assert.lengthOf(tokens, 2)
    for (const token of tokens) {
      const redemption = await openSession()
      const done = await call(
        'POST /api/v1/auth/magic-link/complete',
        {},
        { token, session: redemption }
      )
      assert.equal(done.status, 200)
      await redemption.commit()
    }
    assert.sameMembers(
      established.map((item) => (item as [UserId])[0]),
      [first.id, second.id]
    )
  })

  test('a delayed older session save cannot shorten the lifetime of a newer link', async ({
    assert,
    cleanup,
  }) => {
    const originalNow = Date.now
    const start = originalNow()
    let now = start
    Date.now = () => now
    cleanup(() => {
      Date.now = originalNow
    })
    const first = await insertUser(kit, { email: 'diana.prince@example.test' })
    const second = await insertUser(kit, { email: 'jessica.drew@example.test' })
    const { call, service, context, linkToken, established } = mount('session', {
      expiresIn: { magicLink: '2m' },
    })
    const openSession = await nativeSessionFactory(context, 'reverse')
    const older = await openSession()
    const newer = await openSession()
    assert.equal(older.sessionId, newer.sessionId)
    assert.isUndefined(older.get('accountKit.magicLink.verifier'))
    assert.isUndefined(newer.get('accountKit.magicLink.verifier'))

    const oldRequest = await call(
      'POST /api/v1/auth/magic-link',
      { email: first.email },
      { session: older }
    )
    assert.equal(oldRequest.status, 202)
    const oldToken = linkToken()
    now = start + 60_000
    const newRequest = await call(
      'POST /api/v1/auth/magic-link',
      { email: second.email },
      { session: newer }
    )
    assert.equal(newRequest.status, 202)
    const newToken = linkToken()
    // Both requests opened the session before either wrote. The older response saves last.
    await newer.commit()
    await older.commit()

    now = start + 150_000
    assert.isFalse(await service.account.magicLink.inspect({ token: oldToken }))
    assert.isTrue(await service.account.magicLink.inspect({ token: newToken }))
    const active = await call(
      'POST /api/v1/auth/magic-link/complete',
      {},
      {
        token: newToken,
        session: await openSession(),
      }
    )
    assert.equal(active.status, 200)
    const retired = await call(
      'POST /api/v1/auth/magic-link/complete',
      {},
      {
        token: oldToken,
        session: await openSession(),
      }
    )
    assert.equal(retired.status, 400)
    assert.deepEqual(established, [[second.id, null]])
  })

  test('reissue replaces its proof and the persisted link owns expiry', async ({
    assert,
    cleanup,
  }) => {
    const originalNow = Date.now
    const start = originalNow()
    let now = start
    Date.now = () => now
    cleanup(() => {
      Date.now = originalNow
    })
    const user = await insertUser(kit, { email: 'diana.prince@example.test' })
    const { call, store, linkToken, service } = mount('session', { expiresIn: { magicLink: '2m' } })
    await call('POST /api/v1/auth/magic-link', { email: user.email })
    const replaced = linkToken()
    const binding = store.get('accountKit.magicLink.verifier')
    now = start + 30_000
    await call('POST /api/v1/auth/magic-link', { email: user.email })
    const live = linkToken()
    assert.deepEqual(store.get('accountKit.magicLink.verifier'), binding)
    assert.isFalse(await service.account.magicLink.inspect({ token: replaced }))
    now = start + 150_000
    const done = await call('POST /api/v1/auth/magic-link/complete', {}, { token: live })
    assert.equal(done.status, 400)
    assert.deepEqual(store.get('accountKit.magicLink.verifier'), binding)
  })

  test('an existing dated browser binding can redeem only within its stored deadline', async ({
    assert,
    cleanup,
  }) => {
    const originalNow = Date.now
    const start = originalNow()
    let now = start
    Date.now = () => now
    cleanup(() => {
      Date.now = originalNow
    })
    const first = await insertUser(kit, { email: 'diana.prince@example.test' })
    const second = await insertUser(kit, { email: 'jessica.drew@example.test' })
    const { call, store, linkToken, service } = mount('session', { expiresIn: { magicLink: '2m' } })
    await call('POST /api/v1/auth/magic-link', { email: first.email })
    const firstToken = linkToken()
    await call('POST /api/v1/auth/magic-link', { email: second.email })
    const secondToken = linkToken()
    const { verifier } = store.get('accountKit.magicLink.verifier') as { verifier: string }
    store.put('accountKit.magicLink.verifier', {
      verifier,
      expiresAt: start + 30_000,
      outstanding: 2,
    })

    const within = await call('POST /api/v1/auth/magic-link/complete', {}, { token: firstToken })
    assert.equal(within.status, 200)
    now = start + 30_000
    assert.isTrue(await service.account.magicLink.inspect({ token: secondToken }))
    const expired = await call('POST /api/v1/auth/magic-link/complete', {}, { token: secondToken })
    assert.equal(expired.status, 400)
    assert.isFalse(store.values.has('accountKit.magicLink.verifier'))
    assert.isTrue(await service.account.magicLink.inspect({ token: secondToken }))
  })

  test('a legacy verifier without a deadline is cleared without consuming its link', async ({
    assert,
  }) => {
    const user = await insertUser(kit, { email: 'diana.prince@example.test' })
    const { call, store, linkToken, service } = mount('session')
    await call('POST /api/v1/auth/magic-link', { email: user.email })
    const token = linkToken()
    const binding = store.get('accountKit.magicLink.verifier') as { verifier: string }
    store.put('accountKit.magicLink.verifier', binding.verifier)

    const done = await call('POST /api/v1/auth/magic-link/complete', {}, { token })
    assert.equal(done.status, 400)
    assert.isFalse(store.values.has('accountKit.magicLink.verifier'))
    assert.isTrue(await service.account.magicLink.inspect({ token }))
  })

  test('a failed completion keeps the session verifier for the live link', async ({ assert }) => {
    const user = await insertUser(kit)
    const { call, linkToken, store } = mount('session')
    await call('POST /api/v1/auth/magic-link', { email: user.email })
    const stale = await call('POST /api/v1/auth/magic-link/complete', {}, { token: 'x'.repeat(43) })
    assert.equal(stale.status, 400)
    assert.isTrue(store.values.has('accountKit.magicLink.verifier'))
    const done = await call('POST /api/v1/auth/magic-link/complete', {}, { token: linkToken() })
    assert.equal(done.status, 200)
  })

  test('a refused request keeps the session verifier for the live link', async ({ assert }) => {
    const user = await insertUser(kit)
    const { call, linkToken, store } = mount('session', {
      throttle: { requests: 1, duration: '1m' },
    })
    await call('POST /api/v1/auth/magic-link', { email: user.email })
    const verifier = store.values.get('accountKit.magicLink.verifier')
    const token = linkToken()
    const refused = await call('POST /api/v1/auth/magic-link', { email: user.email })
    assert.equal(refused.status, 429)
    assert.equal(store.values.get('accountKit.magicLink.verifier'), verifier)
    const done = await call('POST /api/v1/auth/magic-link/complete', {}, { token })
    assert.equal(done.status, 200)
  })

  test('session guards ignore a client-supplied challenge', async ({ assert }) => {
    const user = await insertUser(kit)
    const { call, store } = mount('session')
    await call('POST /api/v1/auth/magic-link', {
      email: user.email,
      clientChallenge: deriveClientChallenge('c'.repeat(64)),
    })
    const row = await kit.db.from('login_link_tokens').first()
    assert.equal(
      row.client_challenge,
      deriveClientChallenge(
        (store.values.get('accountKit.magicLink.verifier') as { verifier: string }).verifier
      )
    )
  })

  test('session writes require Shield CSRF middleware', async ({ assert }) => {
    const { call } = mount('session')
    await assert.rejects(
      () => call('POST /api/v1/auth/magic-link', { email: 'a@example.test' }, { csrf: false }),
      /require Shield CSRF middleware/
    )
  })

  test('session guards refuse a request without session middleware', async ({ assert }) => {
    const user = await insertUser(kit)
    const { call, service } = mount('session')
    await assert.rejects(
      () => call('POST /api/v1/auth/magic-link', { email: user.email }, { session: {} as never }),
      /require persistent AdonisJS session middleware/
    )
    assert.isUndefined(service.recorder.calls.find((c) => c.method === 'magicLinkProvision'))
  })

  test('known, unknown and failed requests answer identically', async ({ assert }) => {
    const user = await insertUser(kit)
    const delivery = mount('session')
    delivery.service.recorder.failOn('magicLinkProvision')
    const observer = mount('session', {
      onLifecycleNotification: async () => {
        throw new Error('observer down')
      },
    })
    const outputs = [
      await mount('session').call('POST /api/v1/auth/magic-link', { email: 'nobody@example.test' }),
      await delivery.call('POST /api/v1/auth/magic-link', { email: user.email }),
      await observer.call('POST /api/v1/auth/magic-link', { email: user.email }),
    ]
    for (const output of outputs)
      assert.deepEqual(output, { status: 202, body: generic, headers: {} })
    assert.lengthOf(observer.service.recorder.calls, 1)
  })

  test('access-token clients hold their own verifier', async ({ assert }) => {
    const user = await insertUser(kit)
    const { call, established, linkToken } = mount('access_tokens')
    const verifier = 'c'.repeat(64)
    const missing = await call('POST /api/v1/auth/magic-link', { email: user.email })
    assert.equal(missing.status, 422)
    assert.equal(missing.body.errors[0].code, 'E_ACCOUNT_KIT_INVALID_INPUT')
    const requested = await call('POST /api/v1/auth/magic-link', {
      email: user.email,
      clientChallenge: deriveClientChallenge(verifier),
    })
    assert.deepEqual(requested, { status: 202, body: generic, headers: {} })

    const token = linkToken()
    const noVerifier = await call('POST /api/v1/auth/magic-link/complete', {}, { token })
    assert.equal(noVerifier.body.errors[0].code, 'E_ACCOUNT_KIT_INVALID_MAGIC_LINK')
    const done = await call('POST /api/v1/auth/magic-link/complete', { verifier }, { token })
    assert.equal(done.status, 200)
    assert.equal(done.body.token, `public:credential:${user.id}`)
    assert.equal(done.body.account.id, user.id)
    assert.deepEqual(established, [[user.id, [], '1h']])
    const again = await call('POST /api/v1/auth/magic-link/complete', { verifier }, { token })
    assert.equal(again.status, 400)
  })

  test('a wrong verifier burns the link', async ({ assert }) => {
    const user = await insertUser(kit)
    const { call, linkToken, service } = mount('access_tokens')
    await call('POST /api/v1/auth/magic-link', {
      email: user.email,
      clientChallenge: deriveClientChallenge('c'.repeat(64)),
    })
    const token = linkToken()
    const wrong = await call(
      'POST /api/v1/auth/magic-link/complete',
      { verifier: 'd'.repeat(64) },
      { token }
    )
    assert.equal(wrong.status, 400)
    assert.isFalse(await service.account.magicLink.inspect({ token }))
  })

  test('inspection is read-only and maps an invalid link to its own code', async ({ assert }) => {
    const user = await insertUser(kit)
    const { call, linkToken, service } = mount('access_tokens')
    await call('POST /api/v1/auth/magic-link', {
      email: user.email,
      clientChallenge: deriveClientChallenge('c'.repeat(64)),
    })
    const token = linkToken()
    for (let index = 0; index < 2; index++) {
      const output = await call('POST /api/v1/auth/magic-link/inspect', {}, { token })
      assert.deepEqual(output.body, { valid: true })
      assert.equal(output.headers['Referrer-Policy'], 'no-referrer')
    }
    assert.isTrue(await service.account.magicLink.inspect({ token }))
    const invalid = await call(
      'POST /api/v1/auth/magic-link/inspect',
      {},
      { token: 'y'.repeat(43) }
    )
    assert.equal(invalid.status, 400)
    assert.equal(invalid.body.errors[0].code, 'E_ACCOUNT_KIT_INVALID_MAGIC_LINK')
    assert.equal(invalid.headers.Vary, 'Accept')
  })

  test('access-token mounts require publicCredential', ({ assert }) => {
    const { router } = fakeManagedHttp()
    assert.throws(
      () =>
        new ManagedRoutes().register(router, {
          prefix: '/api/v1',
          kit: async () => ({}) as never,
          guard: {
            strategy: 'access_tokens',
            name: 'api',
            forRequest: () => ({}) as never,
            current: async () => ({ userId: 1, tokenId: 1 }),
          },
          enabled: ['magicLinkLogin'],
        }),
      /require publicCredential/
    )
  })

  test('access-token mounts with revocation require credentialForRevocation', ({ assert }) => {
    const { router } = fakeManagedHttp()
    assert.throws(
      () =>
        new ManagedRoutes().register(router, {
          prefix: '/api/v1',
          kit: async () => ({}) as never,
          guard: {
            strategy: 'access_tokens',
            name: 'api',
            forRequest: () => ({}) as never,
            current: async () => ({ userId: 1, tokenId: 1 }),
            publicCredential: () => 'token',
          },
          enabled: ['authentication'],
        }),
      /revocation requires credentialForRevocation/
    )
  })
})
