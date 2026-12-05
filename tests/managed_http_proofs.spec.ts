import { test } from '@japa/runner'
import { RequestFactory } from '@adonisjs/core/factories/http'
import { AccountKit } from '../src/account_kit.ts'
import { ManagedRoutes } from '../src/http/route_registration.ts'
import { fakeManagedHttp, stubGuard } from './helpers/managed_http_fakes.ts'

test.group('managed HTTP dispatch', () => {
  test('POST proof inspection stays read-only, reads token from body, and sets both protective headers', async ({
    assert,
  }) => {
    const { router, routes, context } = fakeManagedHttp()
    let inspected = 0
    let inspectedToken: string | undefined
    let limited = 0
    const kit = {
      managedHttp: {
        assertGuard: () => {},
        consume: async () => {
          limited++
        },
      },
      passwordReset: {
        inspect: async ({ token }: { token: string }) => {
          inspected++
          inspectedToken = token
          return true
        },
        reset: async () => {
          throw new Error('mutated')
        },
      },
    } as unknown as AccountKit
    new ManagedRoutes().register(router, {
      prefix: '/api/v1',
      kit: async () => kit,
      guard: stubGuard({
        strategy: 'access_tokens',
        current: async () => ({ userId: 1, tokenId: 1 }),
      }),
      enabled: ['passwordReset'],
    })
    const ctx = context()
    const bodyData = { token: 'body-proof' }
    let validatedData: unknown
    Object.assign(ctx.request, {
      body: () => bodyData,
      validateUsing: async (
        validator: { validate(data: unknown): Promise<unknown> },
        options?: { data?: unknown }
      ) => {
        validatedData = options?.data
        return validator.validate(options?.data)
      },
    })
    const output = await routes.get('POST /api/v1/auth/password-reset/inspect')!(ctx)
    assert.deepEqual(output, { status: 200, body: { valid: true } })
    assert.strictEqual(validatedData, bodyData)
    assert.equal(inspectedToken, 'body-proof')
    assert.equal(inspected, 1)
    assert.equal(limited, 1)
    assert.deepEqual(ctx.headers, { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' })
  })

  test('proof routes validate against request.body() and reject missing body tokens even if query has one', async ({
    assert,
  }) => {
    for (const completionMode of ['confirm-only', 'set-password'] as const) {
      const { router, routes, context } = fakeManagedHttp()
      const kit = {
        managedHttp: {
          assertGuard: () => {},
          consume: async () => {},
          passwordAllowed: () => true,
          emailVerificationCompletionMode: completionMode,
        },
        passwordReset: { inspect: async () => true, reset: async () => {} },
        magicLink: { inspect: async () => true, complete: async () => ({}) },
        emailVerification: { inspect: async () => true, complete: async () => 'verified' },
        emailPasswordManagement: {
          inspectEmailChange: async () => true,
          completeEmailChange: async () => ({
            id: 7,
            email: 'a@example.test',
            unverifiedEmail: null,
            hasPassword: true,
            emailVerifiedAt: null,
          }),
        },
        invitations: {
          inspect: async () => ({ email: 'a@example.test', role: 'member' }),
          accept: async () => ({
            id: 7,
            email: 'a@example.test',
            unverifiedEmail: null,
            hasPassword: true,
            emailVerifiedAt: null,
          }),
        },
      } as unknown as AccountKit
      new ManagedRoutes().register(router, {
        prefix: '/api/v1',
        kit: async () => kit,
        guard: stubGuard({
          strategy: 'access_tokens',
          current: async () => ({ userId: 7, tokenId: 1 }),
          publicCredential: () => 'opaque',
        }),
        enabled: [
          'passwordReset',
          'magicLinkLogin',
          'emailVerification',
          'emailPasswordManagement',
          'invitations',
        ],
      })
      const targets =
        completionMode === 'confirm-only'
          ? [
              'POST /api/v1/auth/password-reset/inspect',
              'POST /api/v1/auth/password-reset/complete',
              'POST /api/v1/auth/magic-link/inspect',
              'POST /api/v1/auth/magic-link/complete',
              'POST /api/v1/auth/email-verification/inspect',
              'POST /api/v1/auth/email-verification/complete',
              'POST /api/v1/auth/invitations/inspect',
              'POST /api/v1/auth/invitations/accept',
              'POST /api/v1/auth/email-change/inspect',
              'POST /api/v1/auth/email-change/complete',
            ]
          : ['POST /api/v1/auth/email-verification/complete']
      for (const key of targets) {
        const realRequest = new RequestFactory()
          .merge({ url: `${key.split(' ')[1]}?token=query-token-must-be-ignored`, method: 'POST' })
          .create()
        realRequest.updateBody({})
        assert.equal(realRequest.qs().token, 'query-token-must-be-ignored', key)
        assert.deepEqual(realRequest.body(), {}, key)

        const ctx = context()
        Object.assign(ctx.request, {
          qs: () => realRequest.qs(),
          body: () => realRequest.body(),
          validateUsing: async (
            validator: { validate(data: unknown): Promise<unknown> },
            options?: { data?: unknown }
          ) => validator.validate(options?.data ?? realRequest.all()),
        })
        const error = await routes.get(key)!(ctx).then(
          () => null,
          (caught: unknown) => caught as { status?: number; messages?: Array<{ field: string }> }
        )
        assert.equal(error?.status, 422, `${completionMode} ${key}`)
        assert.equal(error?.messages?.[0]?.field, 'token', `${completionMode} ${key}`)
      }
    }
  })

  test('extensions.invitationAcceptance.validate still enforces body-only token extraction in code', async ({
    assert,
  }) => {
    const { router, routes, context } = fakeManagedHttp()
    let customCalled = 0
    let acceptedToken: string | undefined
    const kit = {
      managedHttp: {
        assertGuard: () => {},
        consume: async () => {},
        passwordAllowed: () => true,
      },
      invitations: {
        accept: async ({ token }: { token: string }) => {
          acceptedToken = token
          return {
            id: 7,
            email: 'a@example.test',
            unverifiedEmail: null,
            hasPassword: true,
            emailVerifiedAt: null,
          }
        },
      },
    } as unknown as AccountKit
    new ManagedRoutes().register(router, {
      prefix: '/api/v1',
      kit: async () => kit,
      guard: stubGuard({
        strategy: 'access_tokens',
        current: async () => ({ userId: 7, tokenId: 1 }),
      }),
      enabled: ['invitations'],
      extensions: {
        invitationAcceptance: {
          validate: async () => {
            customCalled++
            return { password: 'password123', registrationData: { name: 'Ada' } }
          },
        },
      },
    })

    const queryOnly = context()
    Object.assign(queryOnly.request, {
      body: () => ({}),
      validateUsing: async (
        validator: { validate(data: unknown): Promise<unknown> },
        options?: { data?: unknown }
      ) => validator.validate(options?.data ?? { token: 'query-token-must-be-ignored' }),
    })
    const rejected = await routes.get('POST /api/v1/auth/invitations/accept')!(queryOnly).then(
      () => null,
      (caught: unknown) => caught as { status?: number; messages?: Array<{ field: string }> }
    )
    assert.equal(rejected?.status, 422)
    assert.equal(rejected?.messages?.[0]?.field, 'token')
    assert.equal(customCalled, 0)

    const withBody = context()
    Object.assign(withBody.request, {
      body: () => ({ token: 'body-invite-token' }),
      validateUsing: async (
        validator: { validate(data: unknown): Promise<unknown> },
        options?: { data?: unknown }
      ) => validator.validate(options?.data),
    })
    const ok = (await routes.get('POST /api/v1/auth/invitations/accept')!(withBody)) as {
      status: number
    }
    assert.equal(ok.status, 201)
    assert.equal(customCalled, 1)
    assert.equal(acceptedToken, 'body-invite-token')
  })

  test('all proof inspect and completion routes consume the real managed budget and set protective headers', async ({
    assert,
  }) => {
    const { router, routes, context } = fakeManagedHttp()
    const keys: string[] = []
    const real = new AccountKit({
      config: {
        authentication: { guard: 'api', strategy: 'access_tokens' },
        throttle: { requests: 20, duration: '15m' },
        limiterSecret: 'a'.repeat(32),
        limiterNamespace: 'proof-test',
        passwordPolicy: {
          minLength: 8,
          maxLength: null,
          letters: false,
          mixedCase: false,
          numbers: false,
          symbols: false,
          minScore: 0,
        },
      },
      limiter: {
        use: () => ({
          consume: async (key: string) => {
            keys.push(key)
          },
        }),
      },
    } as never)
    const user = {
      id: 7,
      email: 'a@example.test',
      unverifiedEmail: null,
      hasPassword: true,
      emailVerifiedAt: null,
    }
    const kit = {
      managedHttp: real.managedHttp,
      passwordReset: { inspect: async () => true, reset: async () => {} },
      emailVerification: { inspect: async () => true, complete: async () => 'verified' },
      emailPasswordManagement: {
        inspectEmailChange: async () => true,
        completeEmailChange: async () => user,
      },
      invitations: {
        inspect: async () => ({ email: user.email, role: 'member' }),
        accept: async () => user,
      },
    } as unknown as AccountKit
    new ManagedRoutes().register(router, {
      prefix: '/api/v1',
      kit: async () => kit,
      guard: stubGuard({
        strategy: 'access_tokens',
        current: async () => ({ userId: 7, tokenId: 1 }),
      }),
      enabled: ['passwordReset', 'emailVerification', 'emailPasswordManagement', 'invitations'],
    })
    for (const path of [
      '/api/v1/auth/password-reset/inspect',
      '/api/v1/auth/password-reset/complete',
      '/api/v1/auth/email-verification/inspect',
      '/api/v1/auth/email-verification/complete',
      '/api/v1/auth/invitations/inspect',
      '/api/v1/auth/invitations/accept',
      '/api/v1/auth/email-change/inspect',
      '/api/v1/auth/email-change/complete',
    ]) {
      const ctx = context()
      await routes.get(`POST ${path}`)!(ctx)
      assert.equal(ctx.headers['Cache-Control'], 'no-store')
      assert.equal(ctx.headers['Referrer-Policy'], 'no-referrer')
    }
    assert.equal(keys.length, 8)
    assert.equal(new Set(keys).size, 8)
    assert.isTrue(keys.every((key) => !key.includes('192.0.2.1')))
  })

  test('sensitive account routes forward a purpose-bound proof to shared services', async ({
    assert,
  }) => {
    const { router, routes, context } = fakeManagedHttp()
    const account = {
      id: 7,
      email: 'a@example.test',
      unverifiedEmail: null,
      hasPassword: false,
      active: true,
    }
    const calls: Array<{ operation: string; input: unknown }> = []
    const kit = {
      managedHttp: {
        assertGuard: () => {},
        consume: async () => {},
        passwordAllowed: () => true,
      },
      authentication: {
        current: async () => account,
        requireActive: async () => account,
      },
      emailPasswordManagement: {
        changePassword: async (input: unknown) => {
          calls.push({ operation: 'password', input })
          return { revision: null }
        },
        updateProfile: async (input: unknown) => {
          calls.push({ operation: 'profile', input })
          return account
        },
      },
    } as unknown as AccountKit
    new ManagedRoutes().register(router, {
      prefix: '/api/v1',
      kit: async () => kit,
      guard: stubGuard({
        strategy: 'access_tokens',
        current: async () => ({ userId: 7, tokenId: 11 }),
      }),
      enabled: ['emailPasswordManagement'],
    })
    const password = context()
    Object.assign(password.request, {
      validateUsing: async () => ({ newPassword: 'new-password', recentProof: 'password-proof' }),
    })
    await routes.get('POST /api/v1/account/password')!(password)
    const profile = context()
    Object.assign(profile.request, {
      validateUsing: async () => ({ email: 'new@example.test', recentProof: 'email-proof' }),
    })
    await routes.get('PATCH /api/v1/account/profile')!(profile)
    assert.deepEqual(calls, [
      {
        operation: 'password',
        input: {
          actorId: 7,
          currentPassword: undefined,
          recentProof: 'password-proof',
          newPassword: 'new-password',
          keepCurrent: { tokenId: 11 },
        },
      },
      {
        operation: 'profile',
        input: {
          actorId: 7,
          currentPassword: undefined,
          recentProof: 'email-proof',
          email: 'new@example.test',
          keepCurrent: { tokenId: 11 },
        },
      },
    ])
  })
})
