import { test } from '@japa/runner'
import { type AccountKit } from '../src/account_kit.ts'
import {
  E_ACCOUNT_KIT_DELIVERY,
  E_ACCOUNT_KIT_INVALID_SESSION,
  E_ACCOUNT_KIT_SOCIAL_PROOF_INVALID,
} from '../src/errors.ts'
import { ManagedRoutes } from '../src/http/route_registration.ts'
import type { ManagedQuery, ManagedRequestBody } from '../src/http/main.ts'
import type { ManagedSuccessBody } from '../src/http/contracts.ts'
import { generateToken } from '../src/tokens.ts'
import { useTestApp } from './helpers/app.ts'
import { insertUser, makeService } from './helpers/fakes.ts'
import { fakeManagedHttp, stubGuard } from './helpers/managed_http_fakes.ts'

test.group('managed HTTP dispatch', () => {
  test('a committed social GET callback returns accepted when notification delivery fails', async ({
    assert,
  }) => {
    const { router, routes, context } = fakeManagedHttp()
    const kit = {
      managedHttp: { assertGuard: () => {}, consume: async () => {} },
      socialAuthentication: {
        callback: async () => {
          throw new E_ACCOUNT_KIT_DELIVERY('Notification failed after commit')
        },
      },
    } as unknown as AccountKit
    new ManagedRoutes().register(router, {
      prefix: '/api/v1',
      kit: async () => kit,
      guard: stubGuard({
        strategy: 'access_tokens',
        current: async () => ({ userId: 7, tokenId: 11 }),
        publicCredential: () => 'opaque',
      }),
      enabled: ['socialAuthentication'],
      extensions: { social: { providers: ['google'] } },
    })
    const ctx = context({ provider: 'google' })
    Object.assign(ctx.request, {
      input: (key: string) =>
        ({ state: 'valid-state', code: 'provider-code' })[key as 'state' | 'code'],
    })
    const output = await routes.get('GET /api/v1/auth/oauth/:provider/callback')!(ctx)
    assert.deepEqual(output, { status: 202, body: { committed: true } })
  })

  test('a committed social unlink returns typed accepted when notification delivery fails', async ({
    assert,
  }) => {
    const { router, routes, context } = fakeManagedHttp()
    const account = {
      id: 7,
      email: 'a@example.test',
      unverifiedEmail: null,
      hasPassword: true,
      active: true,
    }
    const kit = {
      managedHttp: { assertGuard: () => {}, consume: async () => {} },
      authentication: { current: async () => account },
      socialAuthentication: {
        unlink: async () => {
          throw new E_ACCOUNT_KIT_DELIVERY('Notification failed after unlink commit')
        },
      },
    } as unknown as AccountKit
    new ManagedRoutes().register(router, {
      prefix: '/api/v1',
      kit: async () => kit,
      guard: stubGuard({
        strategy: 'access_tokens',
        current: async () => ({ userId: 7, tokenId: 11 }),
        publicCredential: () => 'opaque',
      }),
      enabled: ['socialAuthentication'],
      extensions: { social: { providers: ['google'] } },
    })
    const ctx = context({ id: '1' })
    Object.assign(ctx.request, { validateUsing: async () => ({ proof: 'valid-proof' }) })
    const output = await routes.get('DELETE /api/v1/account/social-identities/:id')!(ctx)
    const body: ManagedSuccessBody<'account.socialIdentities.unlink'> = { committed: true }
    assert.deepEqual(output, { status: 202, body })
  })

  test('a social unlink ends the caller session once it commits, and only then', async ({
    assert,
  }) => {
    const account = {
      id: 7,
      email: 'a@example.test',
      unverifiedEmail: null,
      hasPassword: true,
      active: true,
    }
    for (const [strategy, outcome, expected, ends] of [
      ['session', 'unlinked', 204, 1],
      ['session', 'committed-failure', 202, 1],
      ['session', 'denied', 403, 0],
      ['access_tokens', 'unlinked', 204, 0],
    ] as const) {
      const { router, routes, context } = fakeManagedHttp()
      let ended = 0
      const kit = {
        managedHttp: { assertGuard: () => {}, consume: async () => {} },
        authentication: { current: async () => account },
        socialAuthentication: {
          unlink: async () => {
            if (outcome === 'committed-failure')
              throw new E_ACCOUNT_KIT_DELIVERY('Notification failed after unlink commit')
            if (outcome === 'denied') throw new E_ACCOUNT_KIT_SOCIAL_PROOF_INVALID()
          },
        },
      } as unknown as AccountKit
      new ManagedRoutes().register(router, {
        prefix: '/api/v1',
        kit: async () => kit,
        guard: stubGuard({
          strategy,
          current: async () =>
            strategy === 'session' ? { userId: 7, revision: null } : { userId: 7, tokenId: 11 },
          publicCredential: () => 'opaque',
          forRequest: () =>
            ({
              strategy,
              terminate: async () => {
                ended++
              },
            }) as never,
        }),
        enabled: ['socialAuthentication'],
        extensions: { social: { providers: ['google'] } },
      })
      const ctx = context({ id: '1' })
      Object.assign(ctx.request, {
        validateUsing: async () => ({ proof: 'valid-proof' }),
        csrfToken: 'trusted-csrf',
      })
      const output = await routes.get('DELETE /api/v1/account/social-identities/:id')!(ctx)
      assert.propertyVal(output, 'status', expected, `${strategy} ${outcome}`)
      assert.equal(ended, ends, `${strategy} ${outcome}`)
    }
  })

  test('the mounted token revocation forwards the selected credential and trusted account', async ({
    assert,
  }) => {
    const { router, routes, context } = fakeManagedHttp()
    const ctx = context()
    const selected = { id: 11, value: 'selected-token' }
    const input = { userId: 7, tokenId: selected.id }
    const requestGuard = {
      strategy: 'access_tokens' as const,
      name: 'api',
      establish: async () => selected,
      terminate: async () => {},
    }
    let revocations = 0
    const kit = {
      managedHttp: { assertGuard: () => {}, consume: async () => {} },
      authentication: {
        current: async () => ({ id: 7, active: true }),
        revokeCredential: async (
          guard: typeof requestGuard,
          credential: typeof selected,
          current: typeof input
        ) => {
          revocations++
          assert.strictEqual(guard, requestGuard)
          assert.strictEqual(credential, selected)
          assert.strictEqual(current, input)
        },
      },
    } as unknown as AccountKit
    new ManagedRoutes().register(router, {
      prefix: '/api/v1',
      kit: async () => kit,
      enabled: ['authentication'],
      guard: stubGuard<typeof selected>({
        strategy: 'access_tokens',
        current: async () => input,
        publicCredential: (credential) => credential.value,
        forRequest: (received) => {
          assert.strictEqual(received, ctx)
          return requestGuard
        },
        credentialForRevocation: async (received) => {
          assert.strictEqual(received, ctx)
          return selected
        },
      }),
    })
    const output = await routes.get('POST /api/v1/account/logout')!(ctx)
    assert.deepEqual(output, { status: 204 })
    assert.equal(revocations, 1)
  })

  test('account writes return only their documented response bodies', async ({ assert }) => {
    const { router, routes, context } = fakeManagedHttp()
    const account = {
      id: 7,
      email: 'a@example.test',
      unverifiedEmail: null,
      hasPassword: true,
      active: true,
    }
    const user = { ...account, emailVerifiedAt: null, passwordHash: 'never expose' }
    const kit = {
      managedHttp: {
        assertGuard: () => {},
        consume: async () => {},
        passwordAllowed: () => true,
      },
      authentication: {
        current: async () => account,
        requireActive: async () => account,
        revokeCredential: async () => {},
      },
      emailPasswordManagement: {
        updateProfile: async () => user,
        changePassword: async () => ({ revision: null }),
      },
      emailVerification: { send: async () => 'sent' },
      invitations: {
        send: async () => ({ id: 2 }),
        list: async () => ({ items: [], nextCursor: null }),
        resend: async () => ({ id: 2 }),
        revoke: async () => {},
      },
    } as unknown as AccountKit
    new ManagedRoutes().register(router, {
      prefix: '/api/v1',
      kit: async () => kit,
      guard: stubGuard({
        strategy: 'access_tokens',
        publicCredential: () => 'opaque',
        current: async () => ({ userId: 7, tokenId: 11 }),
        credentialForRevocation: async () => ({ userId: 7, identifier: 11 }),
      }),
      enabled: ['authentication', 'emailPasswordManagement', 'emailVerification', 'invitations'],
    })
    const expected: Array<[string, number, unknown]> = [
      ['POST /api/v1/account/logout', 204, undefined],
      ['PATCH /api/v1/account/profile', 200, { account }],
      ['POST /api/v1/account/password', 200, { changed: true }],
      ['POST /api/v1/account/email-verification/send', 200, { result: 'sent' }],
      ['POST /api/v1/account/invitations', 201, { id: 2 }],
      ['GET /api/v1/account/invitations', 200, { items: [], nextCursor: null }],
      ['POST /api/v1/account/invitations/:id/resend', 200, { id: 2 }],
      ['DELETE /api/v1/account/invitations/:id', 204, undefined],
    ]
    for (const [route, status, body] of expected) {
      const output = await routes.get(route)!(context({ id: '2' }))
      assert.equal((output as { status: number }).status, status)
      assert.deepEqual((output as { body?: unknown }).body, body)
    }
  })

  test('representation failures preserve committed invitation, email, and profile responses', async ({
    assert,
  }) => {
    const { router, routes, context } = fakeManagedHttp()
    const user = {
      id: 7,
      email: 'a@example.test',
      unverifiedEmail: null,
      hasPassword: true,
      emailVerifiedAt: null,
      passwordHash: 'private',
    }
    const account = {
      id: 7,
      email: user.email,
      unverifiedEmail: null,
      hasPassword: true,
      active: true,
    }
    const kit = {
      managedHttp: {
        assertGuard: () => {},
        consume: async () => {},
        passwordAllowed: () => true,
      },
      authentication: { current: async () => account },
      invitations: { accept: async () => user },
      emailPasswordManagement: {
        completeEmailChange: async () => user,
        updateProfile: async () => user,
      },
    } as unknown as AccountKit
    new ManagedRoutes().register(router, {
      prefix: '/api/v1',
      kit: async () => kit,
      guard: stubGuard({
        strategy: 'access_tokens',
        current: async () => ({ userId: 7, tokenId: 11 }),
      }),
      enabled: ['invitations', 'emailPasswordManagement'],
      extensions: {
        representAccount: async () => {
          throw new Error('private rendering failure')
        },
      },
    })
    for (const [path, status] of [
      ['POST /api/v1/auth/invitations/:token', 201],
      ['POST /api/v1/auth/email-change/:token', 200],
      ['PATCH /api/v1/account/profile', 200],
    ] as const) {
      const diagnostics: unknown[] = []
      const ctx = context({ token: 'secret-proof' })
      Object.assign(ctx, {
        logger: { warn: (data: unknown) => diagnostics.push(data) },
      })
      const output = await routes.get(path)!(ctx)
      assert.deepEqual(output, { status, body: { account } })
      assert.deepEqual(diagnostics, [
        {
          operation: path.includes('invitations')
            ? 'auth.invitation.accept'
            : path.includes('email-change')
              ? 'auth.emailChange.complete'
              : 'account.profile.update',
          outcome: 'representation_failed',
        },
      ])
    }
  })

  test('post-commit notification failure remains a successful write response', async ({
    assert,
  }) => {
    const { router, routes, context } = fakeManagedHttp()
    const kit = {
      managedHttp: { assertGuard: () => {} },
      authentication: {
        current: async () => ({
          id: 1,
          email: 'a@example.test',
          unverifiedEmail: 'a@example.test',
          hasPassword: true,
          active: false,
        }),
      },
      emailVerification: {
        send: async () => {
          throw new E_ACCOUNT_KIT_DELIVERY('private mail failure')
        },
      },
    } as unknown as AccountKit
    new ManagedRoutes().register(router, {
      prefix: '/api/v1',
      kit: async () => kit,
      guard: stubGuard({
        strategy: 'access_tokens',
        current: async () => ({ userId: 1, tokenId: 2 }),
      }),
      enabled: ['emailVerification'],
    })
    const ctx = context()
    const diagnostics: unknown[] = []
    Object.assign(ctx, { logger: { warn: (data: unknown) => diagnostics.push(data) } })
    const output = await routes.get('POST /api/v1/account/email-verification/send')!(ctx)
    const committed: ManagedSuccessBody<'account.emailVerification.send'> = { committed: true }
    assert.deepEqual(output, { status: 202, body: committed })
    assert.deepEqual(diagnostics, [
      {
        operation: 'account.emailVerification.send',
        outcome: 'delivery_failed',
        failure: 'E_ACCOUNT_KIT_DELIVERY',
      },
    ])
  })

  test('password-reset delivery failure retains its public acknowledgement and sanitized diagnostic', async ({
    assert,
  }) => {
    const { router, routes, context } = fakeManagedHttp()
    new ManagedRoutes().register(router, {
      prefix: '/api/v1',
      kit: async () =>
        ({
          managedHttp: { assertGuard: () => {} },
          passwordReset: {
            request: async () => {
              throw new E_ACCOUNT_KIT_DELIVERY('private delivery detail')
            },
          },
        }) as unknown as AccountKit,
      guard: stubGuard({
        strategy: 'access_tokens',
        current: async () => ({ userId: 1, tokenId: 2 }),
      }),
      enabled: ['passwordReset'],
    })
    const diagnostics: unknown[] = []
    const ctx = context()
    Object.assign(ctx, { logger: { warn: (data: unknown) => diagnostics.push(data) } })
    assert.deepEqual(await routes.get('POST /api/v1/auth/password-reset')!(ctx), {
      status: 202,
      body: { message: 'If the account exists, instructions will be sent.' },
    })
    assert.deepEqual(diagnostics, [
      {
        operation: 'auth.passwordReset.request',
        outcome: 'delivery_failed',
        failure: 'E_ACCOUNT_KIT_DELIVERY',
      },
    ])
  })

  test('invitation query contract is separate from its empty request body', ({ expectTypeOf }) => {
    type InvitationListQuery = ManagedQuery<'account.invitation.list'>
    expectTypeOf<{ limit: number; cursor: string }>().toExtend<InvitationListQuery>()
    expectTypeOf<InvitationListQuery>().not.toHaveProperty('email')
    expectTypeOf<{ limit: number; cursor: number }>().not.toExtend<InvitationListQuery>()
    expectTypeOf<ManagedRequestBody<'account.invitation.list'>>().toBeUndefined()
  })

  test('social GET callback query contract represents success and provider denial', ({
    expectTypeOf,
  }) => {
    type CallbackQuery = ManagedQuery<'auth.oauth.callback'>
    expectTypeOf<{ code: string; state: string }>().toExtend<CallbackQuery>()
    expectTypeOf<{ error: string; state: string }>().toExtend<CallbackQuery>()
    expectTypeOf<{ code: string }>().not.toExtend<CallbackQuery>()
  })

  test('negotiated errors preserve an existing Vary value', async ({ assert }) => {
    const { router, routes, context } = fakeManagedHttp()
    new ManagedRoutes().register(router, {
      prefix: '/api/v1',
      kit: async () => ({ managedHttp: { assertGuard: () => {} } }) as unknown as AccountKit,
      guard: stubGuard({
        strategy: 'access_tokens',
        current: async () => {
          throw new E_ACCOUNT_KIT_INVALID_SESSION()
        },
      }),
      enabled: ['invitations'],
    })
    const ctx = context()
    ctx.response.header('Vary', 'Origin')
    const output = await routes.get('GET /api/v1/account/invitations')!(ctx)
    assert.equal((output as { status: number }).status, 401)
    assert.equal(ctx.headers.Vary, 'Origin, Accept')
  })
})

test.group('managed session refresh after a credential change', (group) => {
  const fixture = useTestApp(group)
  for (const change of ['password', 'inactive address'] as const) {
    test(`a failed refresh after changing ${change} reports committed and retains the write`, async ({
      assert,
    }) => {
      const email = 'jessica.drew@example.test'
      const correction = 'spider.woman@example.test'
      const password = generateToken()
      const user = await insertUser(fixture, { email, verified: change === 'password' })
      const { account, users } = makeService(fixture, {
        enabled: ['emailPasswordManagement', 'emailVerification'],
        authentication: { strategy: 'session', guard: 'web' },
      })
      const { router, routes, context } = fakeManagedHttp()
      let refreshes = 0
      new ManagedRoutes().register(router, {
        prefix: '/api/v1',
        kit: async () => account,
        enabled: ['emailPasswordManagement'],
        guard: stubGuard({
          current: async () => ({ userId: user.id, revision: null }),
          forRequest: () => ({
            strategy: 'session',
            name: 'web',
            establish: async () => undefined,
            terminate: async () => {},
            refresh: async () => {
              refreshes++
              throw new E_ACCOUNT_KIT_INVALID_SESSION()
            },
          }),
        }),
      })
      const ctx = context()
      Object.assign(ctx.request, {
        csrfToken: 'csrf-fixture',
        validateUsing: async () =>
          change === 'password'
            ? { currentPassword: 'password123', newPassword: password }
            : { currentPassword: 'password123', email: correction },
      })
      const route =
        change === 'password' ? 'POST /api/v1/account/password' : 'PATCH /api/v1/account/profile'
      assert.deepEqual(await routes.get(route)!(ctx), { status: 202, body: { committed: true } })
      assert.equal(refreshes, 1)
      if (change === 'password') {
        const updated = await fixture.db.from('users').where('id', user.id).firstOrFail()
        assert.isTrue(await fixture.hash.verify(updated.password, password))
      } else {
        const updated = await users.findById(user.id)
        assert.equal(updated?.email, correction)
      }
    })
  }
})
