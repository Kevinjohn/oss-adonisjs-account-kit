import { test } from '@japa/runner'
import { resolveConfig as defineConfig } from '../src/config.ts'
import { makeConfig } from './helpers/fakes.ts'

const users = {
  findByEmail: async () => null,
  findById: async () => null,
  verifyPassword: async () => false,
} as never

test.group('authentication configuration', () => {
  test('uses one named guard and the documented defaults', async ({ assert }) => {
    const config = defineConfig(
      makeConfig({
        users,
        enabled: [],
        authentication: { strategy: 'access_tokens', guard: 'api' },
      })
    )
    assert.deepEqual(config.authentication, {
      strategy: 'access_tokens',
      guard: 'api',
      canAccess: config.authentication?.canAccess,
      clientLimit: { requests: 10, duration: '1m' },
      identityLimit: { requests: 5, duration: '1m', blockDuration: '20m' },
      tokenAbilities: [],
      tokenExpiresIn: '1h',
      tokenTable: 'auth_access_tokens',
      tokenType: 'auth_token',
    })
    assert.isTrue(await config.authentication?.canAccess({ id: 1 } as never, {} as never))
  })

  test('preserves explicit abilities and allows deliberate provider expiry', ({ assert }) => {
    for (const [abilities, expiry, resolvedExpiry] of [
      [['profile:read'], '30m', '30m'],
      [['*'], 'provider', null],
    ] as const) {
      const { authentication } = defineConfig(
        makeConfig({
          users,
          enabled: [],
          authentication: {
            strategy: 'access_tokens',
            guard: 'api',
            tokenAbilities: [...abilities],
            tokenExpiresIn: expiry,
          },
        })
      )
      assert.deepEqual(authentication?.tokenAbilities, [...abilities])
      assert.equal(authentication?.tokenExpiresIn, resolvedExpiry)
    }
  })

  test('rejects unsupported topology and malformed authentication options', ({ assert }) => {
    const cases: Array<[unknown, string]> = [
      [null, 'authentication must be an object'],
      [{ strategy: 'dual', guard: 'api' }, 'strategy must be session or access_tokens'],
      [{ strategy: 'session', guard: '' }, 'guard must name an existing guard'],
      [{ strategy: 'session', guard: ['web', 'api'] }, 'guard must name an existing guard'],
      [{ strategy: 'session', guard: 'web', canAccess: true }, 'canAccess must be a function'],
      [{ strategy: 'session', guard: 'web', canAccess: undefined }, 'canAccess must be a function'],
      [
        { strategy: 'session', guard: 'web', clientLimit: [] },
        'authentication.clientLimit must be an object',
      ],
      [
        { strategy: 'session', guard: 'web', clientLimit: { requests: 0, duration: '1m' } },
        'clientLimit.requests',
      ],
      [
        { strategy: 'session', guard: 'web', identityLimit: { requests: 5, duration: 'bad' } },
        'identityLimit.duration',
      ],
      [
        { strategy: 'session', guard: 'web', identityLimit: { blockDuration: 'bad' } },
        'identityLimit.blockDuration',
      ],
      [{ strategy: 'access_tokens', guard: 'api', tokenAbilities: [' '] }, 'tokenAbilities'],
      [{ strategy: 'access_tokens', guard: 'api', tokenExpiresIn: 'bad' }, 'TTL must'],
      [{ strategy: 'access_tokens', guard: 'api', tokenTable: 'bad-name' }, 'tokenTable'],
      [{ strategy: 'access_tokens', guard: 'api', tokenType: ' ' }, 'tokenType'],
      [{ strategy: 'access_tokens', guard: 'api', tokenType: null }, 'tokenType'],
      [{ strategy: 'access_tokens', guard: 'api', tokenType: 1 }, 'tokenType'],
    ]
    for (const [authentication, message] of cases) {
      assert.throws(
        () =>
          defineConfig(makeConfig({ users, enabled: [], authentication: authentication as never })),
        message
      )
    }
  })
})
