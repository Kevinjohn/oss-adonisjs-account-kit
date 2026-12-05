import { createHash } from 'node:crypto'
import { test } from '@japa/runner'
import type { HttpContext } from '@adonisjs/core/http'
import type { AccountKit } from '../src/account_kit.ts'
import {
  E_ACCOUNT_KIT_POST_COMMIT,
  E_ACCOUNT_KIT_SOCIAL_TRANSACTION_INVALID,
} from '../src/errors.ts'
import type { ManagedGuard } from '../src/http/managed.ts'
import { executeManagedSocial, rememberManagedMethod } from '../src/http/social.ts'
import { ManagedRoutes } from '../src/http/route_registration.ts'
import { socialStateLifetimeMs } from '../src/social_shared.ts'
import { hashToken } from '../src/tokens.ts'
import { readTimestamp } from '../src/timestamps.ts'
import { useTestApp } from './helpers/app.ts'
import { makeService } from './helpers/fakes.ts'
import { clientChallenge, provider, verifier } from './helpers/social_identity.ts'
import { fakeManagedHttp, sessionStore, stubGuard } from './helpers/managed_http_fakes.ts'

type SocialAuthentication = AccountKit['socialAuthentication']
const serverVerifier = 'v'.repeat(43)

function context(body: Record<string, unknown> = {}, params: Record<string, string> = {}) {
  const session = sessionStore()
  const response = {
    ok: (value: unknown) => ({ status: 200, body: value }),
    noContent: () => ({ status: 204 }),
  }
  return {
    params,
    session,
    request: {
      body: () => body,
      validateUsing: async () => body,
      input: (key: string) => body[key],
    },
    response,
  } as unknown as HttpContext
}

function guard(
  strategy: 'session' | 'access_tokens' = 'session'
): ManagedGuard<{ opaque: string }> {
  return stubGuard({
    strategy,
    current: async () => ({ userId: 7, revision: 'trusted' }),
    publicCredential: (credential) => credential.opaque,
  })
}

function seedSessionState(
  ctx: HttpContext,
  state: string,
  value: {
    verifier: string
    intent: string
    provider: string
    expiresAt?: number
    phase?: 'continuation'
  }
): void {
  const key = `accountKit.social.${createHash('sha256').update(state).digest('hex')}`
  const expiresAt = value.expiresAt ?? Date.now() + socialStateLifetimeMs
  const session = (ctx as unknown as { session: { put(key: string, value: unknown): void } })
    .session
  session.put(key, { phase: 'oauth_state', ...value, expiresAt })
  session.put('accountKit.social.pendingStates', [{ key, expiresAt }])
}

const social = { providers: ['google'] as const }

test.group('managed social HTTP', () => {
  test('a failing signed hint writer cannot fail established authentication', async ({
    assert,
  }) => {
    const ctx = context()
    await assert.doesNotReject(() =>
      rememberManagedMethod(ctx, 'auth.oauth.callback', 'google', {
        providers: ['google'],
        rememberLastUsedMethod: async () => {
          throw new Error('signed cookie write failed')
        },
      })
    )
  })
  test('both callback transports reject absent, empty and non-string codes before Ally', async ({
    assert,
  }) => {
    let called = false
    const service = {
      callback: async () => {
        called = true
      },
    } as unknown as SocialAuthentication
    for (const code of [undefined, '', 7]) {
      for (const [name, strategy] of [
        ['auth.oauth.callback', 'session'],
        ['auth.oauth.complete', 'access_tokens'],
      ] as const) {
        const ctx = context({ state: 'callback-state', code }, { provider: 'google' })
        await assert.rejects(
          () =>
            executeManagedSocial({
              name,
              context: ctx,
              social: service,
              guard: guard(strategy),
              extension: social,
            }),
          /Invalid social transaction/
        )
      }
    }
    assert.isFalse(called)
  })

  test('session begin creates a server-held verifier and binds its challenge to the service', async ({
    assert,
  }) => {
    const ctx = context(
      { intent: 'login', clientChallenge: 'caller-controlled' },
      { provider: 'google' }
    )
    let challenge = ''
    const service = {
      begin: async (input: { clientChallenge: string }) => {
        challenge = input.clientChallenge
        return { state: 'server-state', url: 'https://provider.example/authorize' }
      },
    } as unknown as SocialAuthentication
    const result = await executeManagedSocial({
      name: 'auth.oauth.redirect',
      context: ctx,
      social: service,
      guard: guard(),
      extension: social,
    })
    const key = `accountKit.social.${createHash('sha256').update('server-state').digest('hex')}`
    const saved = (
      ctx as unknown as { session: { get(key: string): { verifier: string } } }
    ).session.get(key)
    assert.equal(challenge, createHash('sha256').update(saved.verifier).digest('base64url'))
    assert.notEqual(challenge, 'caller-controlled')
    assert.deepEqual(result, {
      status: 200,
      body: { authorizationUrl: 'https://provider.example/authorize' },
    })
  })

  test('abandoned session states are bounded and expired entries are pruned', async ({
    assert,
  }) => {
    const ctx = context({ intent: 'login' }, { provider: 'google' })
    const store = (ctx as unknown as { session: { get(key: string): unknown } }).session
    seedSessionState(ctx, 'expired-state', {
      verifier: 'expired',
      intent: 'login',
      provider: 'google',
      expiresAt: Date.now() - 1,
    })
    let next = 0
    const service = {
      begin: async () => ({ state: `new-state-${++next}`, url: 'https://provider.example' }),
    } as unknown as SocialAuthentication
    for (let i = 0; i < 12; i++)
      await executeManagedSocial({
        name: 'auth.oauth.redirect',
        context: ctx,
        social: service,
        guard: guard(),
        extension: social,
      })
    const entries = store.get('accountKit.social.pendingStates') as Array<{ key: string }>
    assert.lengthOf(entries, 8)
    const expiredKey = `accountKit.social.${createHash('sha256').update('expired-state').digest('hex')}`
    const oldestKey = `accountKit.social.${createHash('sha256').update('new-state-1').digest('hex')}`
    assert.isUndefined(store.get(expiredKey))
    assert.isUndefined(store.get(oldestKey))
    assert.isTrue(entries.every(({ key }) => store.get(key) !== undefined))
  })

  test('session callback redeems with the stored verifier and does not put a credential in JSON', async ({
    assert,
  }) => {
    const ctx = context({ state: 'callback-state', code: 'provider-code' }, { provider: 'google' })
    seedSessionState(ctx, 'callback-state', {
      verifier: serverVerifier,
      intent: 'login',
      provider: 'google',
    })
    const service = {
      callback: async (input: unknown) => {
        assert.deepEqual(input, {
          state: 'callback-state',
          provider: 'google',
          intent: 'login',
          current: undefined,
          callback: ctx,
          admit: undefined,
        })
        return { kind: 'handoff', status: 'linked', userId: 7, handoffCode: 'once' }
      },
      redeemHandoff: async (input: { verifier: string; code: string }) => {
        assert.equal(input.verifier, serverVerifier)
        assert.equal(input.code, 'once')
        return { account: { id: 7, active: true }, credential: { opaque: 'never-in-JSON' } }
      },
    } as unknown as SocialAuthentication
    const result = await executeManagedSocial({
      name: 'auth.oauth.callback',
      context: ctx,
      social: service,
      guard: guard(),
      extension: social,
    })
    assert.deepEqual(result, {
      status: 200,
      body: { status: 'linked', account: { id: 7, active: true } },
    })
    assert.notInclude(JSON.stringify(result), 'never-in-JSON')
  })

  test('session confirmation creates a server-held verifier and stores a confirm intent', async ({
    assert,
  }) => {
    const ctx = context(
      { verificationToken: 'verify-token', clientChallenge: 'caller-controlled' },
      { provider: 'google' }
    )
    let challenge = ''
    const service = {
      beginConfirmation: async (input: { clientChallenge: string }) => {
        challenge = input.clientChallenge
        return { state: 'confirm-state', url: 'https://provider.example/confirm' }
      },
    } as unknown as SocialAuthentication
    const result = await executeManagedSocial({
      name: 'auth.oauth.confirmation',
      context: ctx,
      social: service,
      guard: guard(),
      extension: social,
    })
    const key = `accountKit.social.${createHash('sha256').update('confirm-state').digest('hex')}`
    const saved = (
      ctx as unknown as {
        session: { get(key: string): { verifier: string; intent: string; provider: string } }
      }
    ).session.get(key)
    assert.equal(challenge, createHash('sha256').update(saved.verifier).digest('base64url'))
    assert.notEqual(challenge, 'caller-controlled')
    assert.equal(saved.intent, 'confirm')
    assert.equal(saved.provider, 'google')
    assert.deepEqual(result, {
      status: 200,
      body: { authorizationUrl: 'https://provider.example/confirm' },
    })
  })

  test('session registration redeems with the stored verifier and remembers its provider', async ({
    assert,
  }) => {
    const ctx = context({ continuation: 'continuation-state', email: 'new@example.test' })
    seedSessionState(ctx, 'continuation-state', {
      phase: 'continuation',
      verifier: serverVerifier,
      intent: 'login',
      provider: 'google',
    })
    let remembered: string | null = null
    const service = {
      completeRegistration: async () => ({
        kind: 'handoff',
        status: 'new',
        userId: 7,
        handoffCode: 'once',
      }),
      redeemHandoff: async (input: { verifier: string; code: string }) => {
        assert.equal(input.verifier, serverVerifier)
        assert.equal(input.code, 'once')
        return { account: { id: 7, active: true }, credential: { opaque: 'never-in-JSON' } }
      },
    } as unknown as SocialAuthentication
    const result = await executeManagedSocial({
      name: 'auth.oauth.registration',
      context: ctx,
      social: service,
      guard: guard(),
      extension: {
        ...social,
        rememberLastUsedMethod: async (_context, method) => {
          remembered = method
        },
      },
    })
    assert.deepEqual(result, {
      status: 200,
      body: { status: 'new', account: { id: 7, active: true } },
    })
    assert.equal(remembered, 'google')
    const key = `accountKit.social.${createHash('sha256').update('continuation-state').digest('hex')}`
    assert.isUndefined(
      (ctx as unknown as { session: { get(key: string): unknown } }).session.get(key)
    )
  })

  test('a session continuation gets a fresh lifetime and the callback receives admit', async ({
    assert,
  }) => {
    const ctx = context({ state: 'begin-state', code: 'provider-code' }, { provider: 'google' })
    // The begin state has a minute left; the continuation must not inherit that deadline.
    seedSessionState(ctx, 'begin-state', {
      verifier: serverVerifier,
      intent: 'login',
      provider: 'google',
      expiresAt: Date.now() + 60_000,
    })
    const admit = async () => {}
    const service = {
      callback: async (input: { admit?: unknown }) => {
        assert.strictEqual(input.admit, admit)
        return { kind: 'registration_required', status: 'new', continuation: 'continuation-state' }
      },
    } as unknown as SocialAuthentication
    const before = Date.now()
    await executeManagedSocial({
      name: 'auth.oauth.callback',
      context: ctx,
      social: service,
      guard: guard(),
      extension: { ...social, admit },
    })
    const key = `accountKit.social.${createHash('sha256').update('continuation-state').digest('hex')}`
    const stored = (
      ctx as unknown as { session: { get(key: string): { expiresAt: number } } }
    ).session.get(key)
    assert.isAtLeast(stored.expiresAt, before + socialStateLifetimeMs)
  })

  test('consumed browser OAuth state is forgotten when a follow-up throws', async ({ assert }) => {
    const state = 'callback-state'
    const ctx = context({ state, code: 'provider-code' }, { provider: 'google' })
    seedSessionState(ctx, state, { verifier: serverVerifier, intent: 'login', provider: 'google' })
    const key = `accountKit.social.${createHash('sha256').update(state).digest('hex')}`
    const failure = new E_ACCOUNT_KIT_POST_COMMIT('Provider signup committed')
    let called = 0
    const service = {
      callback: async () => {
        called++
        throw failure
      },
    } as unknown as SocialAuthentication
    const run = () =>
      executeManagedSocial({
        name: 'auth.oauth.callback',
        context: ctx,
        social: service,
        guard: guard(),
        extension: social,
      })

    await assert.rejects(run, E_ACCOUNT_KIT_POST_COMMIT)
    assert.isUndefined(
      (ctx as HttpContext & { session: ReturnType<typeof sessionStore> }).session.get(key)
    )
    await assert.rejects(run, E_ACCOUNT_KIT_SOCIAL_TRANSACTION_INVALID)
    assert.equal(called, 1)
  })

  test('session callback rejects a provider different from the initiating transaction', async ({
    assert,
  }) => {
    const ctx = context({ state: 'callback-state', code: 'provider-code' }, { provider: 'google' })
    seedSessionState(ctx, 'callback-state', {
      verifier: serverVerifier,
      intent: 'login',
      provider: 'github',
    })
    let called = false
    const service = {
      callback: async () => {
        called = true
      },
    } as unknown as SocialAuthentication
    await assert.rejects(
      () =>
        executeManagedSocial({
          name: 'auth.oauth.callback',
          context: ctx,
          social: service,
          guard: guard(),
          extension: social,
        }),
      /Invalid social transaction/
    )
    assert.isFalse(called)
  })

  test('token link completion passes only selected-guard actor evidence to the service', async ({
    assert,
  }) => {
    const ctx = context(
      { state: 'callback-state', code: 'provider-code', intent: 'link' },
      { provider: 'google' }
    )
    const service = {
      callback: async (input: { current?: unknown; callback: unknown; intent?: string }) => {
        assert.deepEqual(input.current, { userId: 7, revision: 'trusted' })
        assert.equal(input.intent, 'link')
        assert.strictEqual(input.callback, ctx)
        return { kind: 'linked', status: 'linked', userId: 7 }
      },
    } as unknown as SocialAuthentication
    const result = await executeManagedSocial({
      name: 'auth.oauth.complete',
      context: ctx,
      social: service,
      guard: guard('access_tokens'),
      extension: social,
    })
    assert.deepEqual(result, { status: 200, body: { status: 'linked' } })
  })

  test('identity listing omits provider subject and internal user id', async ({ assert }) => {
    const ctx = context()
    const service = {
      list: async () => [
        {
          id: 2,
          userId: 7,
          provider: 'google',
          providerUserId: 'private-subject',
          email: 'owner@example.test',
          emailVerified: true,
        },
      ],
    } as unknown as SocialAuthentication
    const result = await executeManagedSocial({
      name: 'account.socialIdentities.list',
      context: ctx,
      social: service,
      guard: guard(),
      extension: social,
    })
    assert.deepEqual(result, {
      status: 200,
      body: {
        identities: [
          { id: 2, provider: 'google', email: 'owner@example.test', emailVerified: true },
        ],
      },
    })
  })

  test('methods discards a client hint outside the selected public allowlist', async ({
    assert,
  }) => {
    const ctx = context()
    const result = await executeManagedSocial({
      name: 'auth.methods',
      context: ctx,
      social: {} as SocialAuthentication,
      guard: guard(),
      extension: {
        ...social,
        lastUsedMethod: async () => 'unexpected' as 'password',
      },
    })
    assert.deepEqual(result, {
      status: 200,
      body: { providers: ['google'], lastUsedMethod: null },
    })
  })

  test('token redemption records only the provider returned by validated handoff', async ({
    assert,
  }) => {
    const ctx = context({ code: 'handoff-code', verifier: 'v'.repeat(43), provider: 'github' })
    let remembered: string | null = null
    const service = {
      redeemHandoff: async () => ({
        provider: 'google',
        account: { id: 7, active: true },
        credential: { opaque: 'issued-token' },
      }),
    } as unknown as SocialAuthentication
    const result = await executeManagedSocial({
      name: 'auth.oauth.token',
      context: ctx,
      social: service,
      guard: guard('access_tokens'),
      extension: {
        ...social,
        rememberLastUsedMethod: async (_context, method) => {
          remembered = method
        },
      },
    })
    assert.deepEqual(result, {
      status: 200,
      body: { account: { id: 7, active: true }, token: 'issued-token' },
    })
    assert.equal(remembered, 'google')
    remembered = null
    await executeManagedSocial({
      name: 'auth.oauth.token',
      context: context({ code: 'another-code', verifier: 'v'.repeat(43) }),
      social: service,
      guard: guard('access_tokens'),
      extension: {
        ...social,
        rememberLastUsedMethod: async (_context, method) => {
          remembered = method
        },
      },
      methodsEnabled: false,
    })
    assert.isNull(remembered)
  })
})

test.group('managed verified social signup policy', (group) => {
  const kit = useTestApp(group)
  test('a policy failure before commit rolls back signup and returns a masked failure', async ({
    assert,
  }) => {
    const email = 'diana.prince@example.test'
    const policyError = new E_ACCOUNT_KIT_POST_COMMIT('Application policy failed')
    let evaluated = false
    const { account } = makeService(kit, {
      enabled: ['socialAuthentication', 'emailVerification'],
      authentication: {
        strategy: 'session',
        guard: 'web',
        canAccess: async (user, trx) => {
          assert.equal(user.email, email)
          assert.exists(await trx.from('users').where('id', user.id).first())
          evaluated = true
          throw policyError
        },
      },
      socialAuthentication: { providers: { google: provider('wonder-woman', email, true) } },
    })
    const { router, routes, context: createContext } = fakeManagedHttp()
    new ManagedRoutes().register(router, {
      prefix: '/api/v1',
      kit: async () => account,
      enabled: ['socialAuthentication'],
      guard: stubGuard(),
      extensions: { social },
    })
    const { state } = await account.socialAuthentication.begin({
      intent: 'login',
      provider: 'google',
      clientChallenge,
    })
    const ctx = createContext({ provider: 'google' })
    Object.assign(ctx, { session: sessionStore() })
    seedSessionState(ctx, state, { verifier, provider: 'google', intent: 'login' })
    const query: Record<string, string> = { code: 'provider-fixture', state }
    Object.assign(ctx.request, { input: (field: string) => query[field] })
    const response = (await routes.get('GET /api/v1/auth/oauth/:provider/callback')!(ctx)) as {
      status: number
      body: unknown
    }

    assert.isTrue(evaluated)
    for (const table of ['users', 'social_identities', 'social_handoff_codes'])
      assert.isEmpty(await kit.db.from(table))
    assert.lengthOf(await kit.db.from('social_transactions'), 1)
    assert.equal(response.status, 500)
    assert.deepEqual(response.body, {
      errors: [{ code: 'E_ACCOUNT_KIT_OPERATION_FAILED', message: 'Account operation failed.' }],
    })
  })
})

test.group('managed social signup admission', (group) => {
  const kit = useTestApp(group)
  test('a committed-class error from admit rolls back signup instead of answering committed', async ({
    assert,
  }) => {
    const email = 'bruce.wayne@example.test'
    let admitted = false
    const { account } = makeService(kit, {
      enabled: ['socialAuthentication', 'emailVerification'],
      authentication: { strategy: 'session', guard: 'web' },
      socialAuthentication: { providers: { google: provider('batman', email, true) } },
    })
    const { router, routes, context: createContext } = fakeManagedHttp()
    new ManagedRoutes().register(router, {
      prefix: '/api/v1',
      kit: async () => account,
      enabled: ['socialAuthentication'],
      guard: stubGuard(),
      extensions: {
        social: {
          ...social,
          admit: async () => {
            admitted = true
            throw new E_ACCOUNT_KIT_POST_COMMIT('Application admission failed')
          },
        },
      },
    })
    const { state } = await account.socialAuthentication.begin({
      intent: 'login',
      provider: 'google',
      clientChallenge,
    })
    const ctx = createContext({ provider: 'google' })
    Object.assign(ctx, { session: sessionStore() })
    seedSessionState(ctx, state, { verifier, provider: 'google', intent: 'login' })
    const query: Record<string, string> = { code: 'provider-fixture', state }
    Object.assign(ctx.request, { input: (field: string) => query[field] })
    // Developer misuse reaches the application's exception handler instead of a committed 202.
    await assert.rejects(
      () => routes.get('GET /api/v1/auth/oauth/:provider/callback')!(ctx),
      'An Account Kit transaction callback threw a committed-failure error before commit'
    )

    assert.isTrue(admitted)
    for (const table of ['users', 'social_identities', 'social_handoff_codes'])
      assert.isEmpty(await kit.db.from(table))
  })
})

test.group('managed social account representation', (group) => {
  const kit = useTestApp(group)
  for (const strategy of ['session', 'access_tokens'] as const) {
    test(`applies the app representation after a ${strategy} handoff`, async ({ assert }) => {
      const email = 'diana.prince@example.test'
      const name = strategy === 'session' ? 'web' : 'api'
      const { account } = makeService(kit, {
        enabled: ['socialAuthentication', 'emailVerification'],
        authentication: { strategy, guard: name },
        socialAuthentication: { providers: { google: provider('wonder-woman', email, true) } },
      })
      const { router, routes, context: createContext } = fakeManagedHttp()
      const session = sessionStore()
      new ManagedRoutes().register(router, {
        prefix: '/api/v1',
        kit: async () => account,
        enabled: ['socialAuthentication'],
        guard: stubGuard({
          strategy,
          name,
          forRequest: () => ({
            strategy,
            name,
            establish: async () => 'issued-credential',
            terminate: async () => {},
          }),
          publicCredential: (credential) => credential,
        }),
        extensions: {
          social,
          representAccount: (user) => {
            assert.equal(user.email, email)
            return { display: 'Wonder Woman' }
          },
        },
      })
      async function call(key: string, input: Record<string, unknown>, params = {}) {
        const ctx = createContext(params)
        Object.assign(ctx, { session })
        Object.assign(ctx.request, {
          csrfToken: 'csrf-fixture',
          input: (field: string) => input[field],
          validateUsing: async () => input,
        })
        return routes.get(key)!(ctx)
      }

      if (strategy === 'session') {
        const begin = (await call(
          'POST /api/v1/auth/oauth/:provider/redirect',
          {},
          { provider: 'google' }
        )) as {
          body: { authorizationUrl: string }
        }
        const state = new URL(begin.body.authorizationUrl).searchParams.get('state')
        const response = await call(
          'GET /api/v1/auth/oauth/:provider/callback',
          {
            code: 'provider-fixture',
            state,
          },
          { provider: 'google' }
        )
        assert.deepEqual(response, {
          status: 200,
          body: { status: 'new', account: { display: 'Wonder Woman' } },
        })
      } else {
        const start = await account.socialAuthentication.begin({
          provider: 'google',
          intent: 'login',
          clientChallenge,
        })
        const result = await account.socialAuthentication.callback({
          state: start.state,
          callback: {},
        })
        if (!('handoffCode' in result)) throw new Error('Expected handoff')
        const response = await call('POST /api/v1/auth/oauth/token', {
          code: result.handoffCode,
          verifier,
        })
        assert.deepEqual(response, {
          status: 200,
          body: { account: { display: 'Wonder Woman' }, token: 'issued-credential' },
        })
      }
    })
  }
})

test.group('managed social provider failures', (group) => {
  const kit = useTestApp(group)
  test('a provider failure behind the generic 400 is logged by category only', async ({
    assert,
  }) => {
    const sentinel = 'provider-secret-sentinel'
    const failing = {
      ...provider('wonder-woman', 'diana.prince@example.test', true),
      resolve: async () => {
        throw new Error(`token exchange failed: ${sentinel}`)
      },
    }
    const { account } = makeService(kit, {
      enabled: ['socialAuthentication', 'emailVerification'],
      authentication: { strategy: 'session', guard: 'web' },
      socialAuthentication: { providers: { google: failing } },
    })
    const { router, routes, context: createContext } = fakeManagedHttp()
    new ManagedRoutes().register(router, {
      prefix: '/api/v1',
      kit: async () => account,
      enabled: ['socialAuthentication'],
      guard: stubGuard(),
      extensions: { social },
    })
    const { state } = await account.socialAuthentication.begin({
      intent: 'login',
      provider: 'google',
      clientChallenge,
    })
    const ctx = createContext({ provider: 'google' })
    const logged: unknown[] = []
    Object.assign(ctx, {
      session: sessionStore(),
      logger: {
        warn: (...args: unknown[]) => void logged.push(args),
        error: (...args: unknown[]) => void logged.push(args),
      },
    })
    seedSessionState(ctx, state, { verifier, provider: 'google', intent: 'login' })
    const query: Record<string, string> = { code: 'provider-fixture', state }
    Object.assign(ctx.request, { input: (field: string) => query[field] })
    const response = (await routes.get('GET /api/v1/auth/oauth/:provider/callback')!(ctx)) as {
      status: number
      body: unknown
    }

    assert.equal(response.status, 400)
    assert.equal(
      (response.body as { errors: { code: string }[] }).errors[0].code,
      'E_ACCOUNT_KIT_SOCIAL_TRANSACTION_INVALID'
    )
    assert.deepEqual(logged, [
      [
        { operation: 'auth.oauth.callback', outcome: 'provider_failed', failure: 'Error' },
        'Managed social provider failed',
      ],
    ])
    assert.notInclude(JSON.stringify([logged, response]), sentinel)
  })
})

test.group('managed social state lifetime', (group) => {
  const kit = useTestApp(group)
  test('session states expire with the service transactions they carry', async ({ assert }) => {
    const { account } = makeService(kit, {
      enabled: ['socialAuthentication', 'emailVerification'],
      registration: { availability: 'open' },
      socialAuthentication: { providers: { google: provider('lifetime-subject', null, false) } },
      authentication: { strategy: 'session', guard: 'web' },
    })
    const ctx = context({ intent: 'login' }, { provider: 'google' })
    const session = (ctx as unknown as { session: { get(key: string): unknown } }).session
    const sessionExpiry = (value: string) =>
      (
        session.get(`accountKit.social.${createHash('sha256').update(value).digest('hex')}`) as {
          expiresAt: number
        }
      ).expiresAt
    const serviceExpiry = async (value: string) => {
      const row = await kit.db.from('social_transactions').where('hash', hashToken(value)).first()
      return readTimestamp(row.expires_at)!.toMillis()
    }
    const realNow = Date.now
    // One controlled clock for the service (Luxon reads Date.now) and the browser session state.
    const frozen = Math.floor(realNow() / 1000) * 1000
    Date.now = () => frozen
    try {
      const redirect = (await executeManagedSocial({
        name: 'auth.oauth.redirect',
        context: ctx,
        social: account.socialAuthentication,
        guard: guard(),
        extension: social,
      })) as { body: { authorizationUrl: string } }
      const state = new URL(redirect.body.authorizationUrl).searchParams.get('state')!
      assert.equal(sessionExpiry(state), await serviceExpiry(state))

      Object.assign(ctx.request, {
        input: (key: string) => ({ state, code: 'provider-code' })[key],
      })
      const result = (await executeManagedSocial({
        name: 'auth.oauth.callback',
        context: ctx,
        social: account.socialAuthentication,
        guard: guard(),
        extension: social,
      })) as { body: { continuation: string } }
      const { continuation } = result.body
      assert.equal(sessionExpiry(continuation), await serviceExpiry(continuation))
    } finally {
      Date.now = realNow
    }
  })
})
