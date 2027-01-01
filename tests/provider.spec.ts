import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { HttpContext } from '@adonisjs/core/http'
import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import { AccountKit, defineConfig } from '../src/account_kit.ts'
import { E_ACCOUNT_KIT_CAPABILITY_DISABLED, E_ACCOUNT_KIT_INVALID_TOKEN } from '../src/errors.ts'
import { fakeAccountKit } from '../src/testing/main.ts'
import { ManagedRoutes } from '../src/http/route_registration.ts'
import { bootTestApp, useTestApp } from './helpers/app.ts'
import { makeConfig, makeUsersAdapter } from './helpers/fakes.ts'
import { provider } from './helpers/social_identity.ts'
import { stubGuard } from './helpers/managed_http_fakes.ts'

test.group('account kit provider', (group) => {
  const kit = useTestApp(group, { accountKitProvider: 'source' })

  group.setup(() => {
    kit.app.config.set(
      'account_kit',
      defineConfig(
        makeConfig({
          users: makeUsersAdapter(kit.db, kit.hash),
          authentication: { strategy: 'session', guard: 'web' },
        })
      )
    )
  })

  test('resolves one class-bound service with all namespaces', async ({ assert }) => {
    const first = await kit.app.container.make(AccountKit)
    const second = await kit.app.container.make(AccountKit)
    assert.equal(first, second)
    assert.property(first.passwordReset, 'request')
    assert.property(first.emailVerification, 'send')
    assert.property(first.invitations, 'accept')
    assert.property(first.emailPasswordManagement, 'completeEmailChange')
    assert.notProperty(first, 'recovery')
    assert.notProperty(first, 'verification')
    assert.notProperty(first, 'credentials')
  })

  test('resolves the account_kit alias to the class-bound singleton', async ({ assert }) => {
    const aliased = await kit.app.container.make('account_kit.manager')
    assert.equal(aliased, await kit.app.container.make(AccountKit))
  })

  test('binds one managed routes service that records each router', async ({ assert }) => {
    const managedRoutes = await kit.app.container.make('account_kit.managed_routes')
    assert.instanceOf(managedRoutes, ManagedRoutes)
    assert.equal(await kit.app.container.make('account_kit.managed_routes'), managedRoutes)
  })

  test('exports the container singleton from the service entry point', async ({ assert }) => {
    const service = await import('../services/main.js')
    const resolved = await kit.app.container.make(AccountKit)
    assert.equal(service.default, resolved)
  })

  test('restores the imported service when a fake scope throws', async ({ assert }) => {
    const { default: service } = await import('../services/main.js')
    const token = 'unissued-token'
    const original = service.emailVerification
    const failure = new Error('test failed after using the fake')

    await assert.rejects(async () => {
      using fake = await fakeAccountKit(kit.app, {
        registration: {
          register: async ({ email }) => ({
            id: 42,
            email,
            unverifiedEmail: null,
            hasPassword: true,
            emailVerifiedAt: null,
          }),
        },
        emailVerification: { complete: async () => 'verified' },
      })
      void fake
      assert.equal(
        await service.emailVerification.complete({ token, password: 'Password903' }),
        'verified'
      )
      const account = await service.registration.register({
        email: 'fake@example.test',
        password: 'Password903',
      })
      assert.equal(account.id, 42)
      assert.isFalse(await service.emailVerification.inspect({ token }))
      await assert.rejects(
        () => original.complete({ token, password: 'Password903' }),
        E_ACCOUNT_KIT_INVALID_TOKEN
      )
      throw failure
    }, /test failed after using the fake/)

    assert.strictEqual(service.emailVerification, original)
    await assert.rejects(
      () => service.emailVerification.complete({ token, password: 'Password903' }),
      E_ACCOUNT_KIT_INVALID_TOKEN
    )
    await assert.rejects(
      () => service.registration.register({ email: 'fake@example.test', password: 'Password903' }),
      E_ACCOUNT_KIT_CAPABILITY_DISABLED
    )
  })

  test('fakes disabled social methods without enabling other social methods', async ({
    assert,
  }) => {
    const service = await kit.app.container.make(AccountKit)
    const result = { state: 'diana-state', url: 'https://oauth.example.test/diana' }
    {
      using fake = await fakeAccountKit(kit.app, {
        socialAuthentication: { begin: async () => result },
      })
      void fake
      assert.equal(typeof service.socialAuthentication.begin, 'function')
      assert.strictEqual(
        await service.socialAuthentication.begin({
          intent: 'login',
          provider: 'github',
          clientChallenge: 'A'.repeat(43),
        }),
        result
      )
      assert.throws(() => service.socialAuthentication.list, E_ACCOUNT_KIT_CAPABILITY_DISABLED)
    }
    assert.throws(() => service.socialAuthentication, E_ACCOUNT_KIT_CAPABILITY_DISABLED)
  })

  test('keeps enabled social methods available when enumerating a faked capability', async ({
    assert,
    cleanup,
  }) => {
    const other = await bootTestApp({ accountKitProvider: 'source' })
    cleanup(() => other.close())
    other.app.config.set(
      'account_kit',
      defineConfig(
        makeConfig({
          users: makeUsersAdapter(other.db, other.hash),
          enabled: ['socialAuthentication', 'emailVerification'],
          authentication: { strategy: 'session', guard: 'web' },
          registration: { availability: 'open' },
          socialAuthentication: {
            providers: { github: provider('diana', 'diana@example.test', true) },
          },
        })
      )
    )
    const service = await other.app.container.make(AccountKit)
    const begin = async () => ({ state: 'diana-state', url: 'https://oauth.example.test/diana' })
    using fake = await fakeAccountKit(other.app, { socialAuthentication: { begin } })
    void fake

    const social = service.socialAuthentication
    assert.isTrue('list' in social)
    assert.include(Object.keys(social), 'list')
    assert.isFunction({ ...social }.list)
    assert.strictEqual(social.begin, begin)
  })

  test('fakes one session method while preserving its siblings', async ({ assert }) => {
    const { default: service } = await import('../services/main.js')
    const result = [
      {
        id: 1,
        label: 'Diana’s browser',
        createdAt: '2026-01-01T00:00:00.000Z',
        lastSeenAt: null,
        expiresAt: null,
        current: true,
      },
    ]
    using fake = await fakeAccountKit(kit.app, {
      authentication: { sessions: { list: async () => result } },
    })
    void fake
    assert.strictEqual(
      await service.authentication.sessions.list({ current: { userId: 1, revision: null } }),
      result
    )
    assert.equal(typeof service.authentication.sessions.revoke, 'function')
    assert.equal(typeof service.authentication.sessions.revokeAllForUser, 'function')
  })

  test('fakes invitation calls for default and manual delivery', async ({ assert }) => {
    const { default: service } = await import('../services/main.js')
    const at = DateTime.utc()
    const invitation = {
      id: 7,
      email: 'fake@example.test',
      role: 'member',
      scope: null,
      inviterId: 1,
      createdAt: at,
      updatedAt: at,
      expiresAt: at,
    }
    const url = 'https://app.example.test/invitation/fake'
    using fake = await fakeAccountKit(kit.app, {
      invitations: {
        send: async (_input, options) => (options ? { invitation, url } : invitation),
        resend: async () => invitation,
      },
    })
    void fake
    const input = { actorId: 1, email: invitation.email, role: invitation.role }
    assert.strictEqual(await service.invitations.send(input), invitation)
    assert.deepEqual(await service.invitations.send(input, { deliver: 'manual' }), {
      invitation,
      url,
    })
    assert.strictEqual(
      await service.invitations.resend({ actorId: 1, invitationId: 7 }),
      invitation
    )
    assert.isFunction(service.invitations.list)
  })

  test('keeps fakes isolated by application and rejects a second fake on the same app', async ({
    assert,
  }) => {
    const other = await bootTestApp({ accountKitProvider: 'source' })
    try {
      other.app.config.set('account_kit', kit.app.config.get('account_kit'))
      const first = await kit.app.container.make(AccountKit)
      const second = await other.app.container.make(AccountKit)
      const original = first.emailVerification.inspect
      const otherOriginal = second.emailVerification.inspect

      using fake = await fakeAccountKit(kit.app, {
        emailVerification: { inspect: async () => true },
      })
      await assert.rejects(() => fakeAccountKit(kit.app, {}), /already has an active test fake/)
      assert.isTrue(await first.emailVerification.inspect({ token: 'unissued-token' }))
      assert.strictEqual(second.emailVerification.inspect, otherOriginal)

      fake.restore()
      using replacement = await fakeAccountKit(kit.app, {
        emailVerification: { inspect: async () => true },
      })
      fake.restore()
      assert.isTrue(await first.emailVerification.inspect({ token: 'unissued-token' }))
      replacement.restore()
      assert.strictEqual(first.emailVerification.inspect, original)
    } finally {
      await other.close()
    }
  })

  test('uses the fake for a managed HTTP request and restores the real handler', async ({
    assert,
    cleanup,
  }) => {
    const router = await kit.app.container.make('router')
    const managedRoutes = await kit.app.container.make('account_kit.managed_routes')
    managedRoutes.register(router, {
      prefix: '/api/v1',
      enabled: ['emailVerification'],
      kit: () => kit.app.container.make(AccountKit),
      guard: stubGuard(),
    })
    const server = await kit.app.container.make('server')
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
    const request = () =>
      fetch(url, {
        method: 'POST',
        headers: { 'accept': 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({ token: 'unissued-token' }),
      })

    {
      using fake = await fakeAccountKit(kit.app, {
        emailVerification: { inspect: async ({ token }) => token === 'unissued-token' },
      })
      void fake
      const response = await request()
      assert.equal(response.status, 200)
      assert.deepEqual(await response.json(), { valid: true })
    }

    const response = await request()
    assert.equal(response.status, 400)
    assert.deepEqual(await response.json(), {
      errors: [
        { code: 'E_ACCOUNT_KIT_INVALID_EMAIL_TOKEN', message: 'This link is invalid or expired.' },
      ],
    })
  })

  test('rejects a fake when the provider is absent', async ({ assert, cleanup }) => {
    const bare = await bootTestApp()
    cleanup(() => bare.close())

    await assert.rejects(() => fakeAccountKit(bare.app, {}), /Register the Account Kit provider/)
  })

  test('refuses to build the service when the config file is missing', async ({ assert }) => {
    const fresh = await bootTestApp({ accountKitProvider: 'source' })
    try {
      fresh.app.config.set('account_kit', undefined)
      await assert.rejects(() => fresh.app.container.make(AccountKit), /config\/account_kit\.ts/)
    } finally {
      await fresh.close()
    }
  })
})
