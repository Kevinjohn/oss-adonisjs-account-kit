import { test } from '@japa/runner'
import { LimiterResponse, errors } from '@adonisjs/limiter'
import { AccountKit } from '../src/account_kit.ts'
import { resolveConfig as defineConfig } from '../src/config.ts'
import { useTestApp } from './helpers/app.ts'
import { insertUser, makeConfig, makeService } from './helpers/fakes.ts'
import { makeUsersAdapter } from './helpers/users_adapter.ts'

const sessionGuard = (events: string[] = []) => ({
  strategy: 'session' as const,
  name: 'web',
  establish: async (_id: number | string, stamp: string | null) => {
    events.push(`establish:${stamp}`)
    return stamp
  },
  terminate: async () => {
    events.push('terminate')
  },
})

test.group('authentication contract', (group) => {
  const kit = useTestApp(group)

  test('the client budget counts failures across identities and success consumes no budget', async ({
    assert,
  }) => {
    const user = await insertUser(kit)
    const { account } = makeService(kit, {
      authentication: { strategy: 'session', guard: 'web' },
      minRequestMs: 0,
    })
    const guard = sessionGuard()
    for (let i = 0; i < 12; i++) {
      await account.authentication.login(
        { email: user.email, password: 'password123', clientKey: 'shared' },
        guard
      )
    }
    for (let i = 0; i < 10; i++) {
      await assert.rejects(
        () =>
          account.authentication.login(
            { email: `missing${i}@example.test`, password: 'wrong', clientKey: 'shared' },
            guard
          ),
        'Invalid email or password'
      )
    }
    await assert.rejects(
      () =>
        account.authentication.login(
          { email: user.email, password: 'password123', clientKey: 'shared' },
          guard
        ),
      'Too many requests'
    )
  })

  test('a successful identity cannot erase failures against another identity on the same client', async ({
    assert,
  }) => {
    const user = await insertUser(kit)
    const { account } = makeService(kit, {
      authentication: { strategy: 'session', guard: 'web' },
      minRequestMs: 0,
    })
    for (let index = 0; index < 9; index++) {
      await assert.rejects(
        () =>
          account.authentication.login(
            { email: `missing-${index}@example.test`, password: 'wrong', clientKey: 'shared' },
            sessionGuard()
          ),
        'Invalid email or password'
      )
    }
    await account.authentication.login(
      { email: user.email, password: 'password123', clientKey: 'shared' },
      sessionGuard()
    )
    await assert.rejects(
      () =>
        account.authentication.login(
          { email: 'missing-last@example.test', password: 'wrong', clientKey: 'shared' },
          sessionGuard()
        ),
      'Invalid email or password'
    )
    await assert.rejects(
      () =>
        account.authentication.login(
          { email: user.email, password: 'password123', clientKey: 'shared' },
          sessionGuard()
        ),
      'Too many requests'
    )
  })

  test('concurrent failures preserve the shared client limit', async ({ assert }) => {
    const user = await insertUser(kit)
    const { account } = makeService(kit, { authentication: { strategy: 'session', guard: 'web' } })
    const attempts = await Promise.allSettled(
      Array.from({ length: 10 }, (_, index) =>
        account.authentication.login(
          { email: `parallel-${index}@example.test`, password: 'wrong', clientKey: 'parallel' },
          sessionGuard()
        )
      )
    )
    assert.isTrue(attempts.every((result) => result.status === 'rejected'))
    await assert.rejects(
      () =>
        account.authentication.login(
          { email: user.email, password: 'password123', clientKey: 'parallel' },
          sessionGuard()
        ),
      'Too many requests'
    )
  })

  test('parallel guesses against one identity check at most the identity budget', async ({
    assert,
  }) => {
    const user = await insertUser(kit)
    const users = makeUsersAdapter(kit.db, kit.hash)
    let checks = 0
    const { account } = makeService(kit, {
      users: {
        ...users,
        verifyPassword: async (...args) => {
          checks++
          return users.verifyPassword(...args)
        },
      },
      authentication: { strategy: 'session', guard: 'web' },
      minRequestMs: 0,
    })
    const attempts = await Promise.allSettled(
      Array.from({ length: 20 }, () =>
        account.authentication.login(
          { email: user.email, password: 'wrong', clientKey: 'burst' },
          sessionGuard()
        )
      )
    )
    assert.isTrue(attempts.every((result) => result.status === 'rejected'))
    assert.isAtMost(checks, 5)
  })

  test('a refusal the store did not count leaves the stored count alone', async ({ assert }) => {
    const user = await insertUser(kit)
    // An in-memory block refuses before the store is touched, so it reports nothing consumed.
    const decremented: string[] = []
    const limiter = {
      use: () => ({
        consume: async () => {
          throw new errors.E_TOO_MANY_REQUESTS(
            new LimiterResponse({ limit: 10, remaining: 0, consumed: 0, availableIn: 60 })
          )
        },
        decrement: async (key: string) => void decremented.push(key),
      }),
    }
    const account = new AccountKit({
      config: defineConfig(
        makeConfig({
          users: makeUsersAdapter(kit.db, kit.hash),
          authentication: { strategy: 'session', guard: 'web' },
          minRequestMs: 0,
        })
      ),
      db: kit.db,
      limiter: limiter as never,
    })
    await assert.rejects(
      () =>
        account.authentication.login(
          { email: user.email, password: 'password123', clientKey: 'blocked' },
          sessionGuard()
        ),
      'Too many requests'
    )
    assert.deepEqual(decremented, [])
  })

  test('a burst of correct logins on one client leaves no budget spent', async ({ assert }) => {
    const users = await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        insertUser(kit, { email: `office-${index}@example.test` })
      )
    )
    const { account } = makeService(kit, {
      authentication: { strategy: 'session', guard: 'web' },
      minRequestMs: 0,
    })
    const attempts = await Promise.allSettled(
      users.map((user) =>
        account.authentication.login(
          { email: user.email, password: 'password123', clientKey: 'office' },
          sessionGuard()
        )
      )
    )
    assert.isTrue(attempts.some((result) => result.status === 'rejected'))
    for (const user of users) {
      await account.authentication.login(
        { email: user.email, password: 'password123', clientKey: 'office' },
        sessionGuard()
      )
    }
  })

  test('failures unrelated to the credentials spend no login budget', async ({ assert }) => {
    const user = await insertUser(kit)
    const users = makeUsersAdapter(kit.db, kit.hash)
    let outage = true
    const { account } = makeService(kit, {
      users: {
        ...users,
        verifyPassword: async (...args) => {
          if (outage) throw new Error('database offline')
          return users.verifyPassword(...args)
        },
      },
      authentication: { strategy: 'session', guard: 'web' },
      minRequestMs: 0,
    })
    for (let attempt = 0; attempt < 12; attempt++) {
      await assert.rejects(
        () =>
          account.authentication.login(
            { email: user.email, password: 'password123', clientKey: 'outage' },
            sessionGuard()
          ),
        'database offline'
      )
    }
    outage = false
    const { account: signedIn } = await account.authentication.login(
      { email: user.email, password: 'password123', clientKey: 'outage' },
      sessionGuard()
    )
    assert.equal(signedIn.id, user.id)
  })
})

test.group('login limiter store failures', (group) => {
  const kit = useTestApp(group)
  const minRequestMs = 150
  const storeDown = new Error('limiter store unavailable')

  type Failure = 'get' | 'block' | 'decrement' | 'identity reservation'

  /** A limiter whose first budget is the client's and second the identity's. */
  function failingLimiter(failures: Failure[]) {
    const fail = (step: Failure) => {
      if (failures.includes(step)) throw storeDown
    }
    let uses = 0
    return {
      use: () => {
        const budget = uses++ === 0 ? 'client' : 'identity'
        return {
          consume: async () => {
            if (budget === 'identity' && failures.includes('identity reservation'))
              throw new Error('identity budget unavailable')
          },
          get: async () => {
            fail('get')
            return { consumed: 10, limit: 10 }
          },
          block: async () => fail('block'),
          decrement: async () => fail('decrement'),
          delete: async () => {},
        }
      },
    }
  }

  function kitWith(failures: Failure[], users = makeUsersAdapter(kit.db, kit.hash)) {
    return new AccountKit({
      config: defineConfig(
        makeConfig({ users, authentication: { strategy: 'session', guard: 'web' }, minRequestMs })
      ),
      db: kit.db,
      limiter: failingLimiter(failures) as never,
    })
  }

  test('a credential denial keeps its error and timing floor when {failure} fails')
    .with([{ failure: 'get' as const }, { failure: 'block' as const }])
    .run(async ({ assert }, { failure }) => {
      const started = performance.now()
      await assert.rejects(
        () =>
          kitWith([failure]).authentication.login(
            { email: 'missing@example.test', password: 'wrong', clientKey: 'ip' },
            sessionGuard()
          ),
        'Invalid email or password'
      )
      assert.isAtLeast(performance.now() - started, minRequestMs - 1)
    })

  test('a failed refund keeps the unrelated failure it follows', async ({ assert }) => {
    const users = makeUsersAdapter(kit.db, kit.hash)
    users.findByEmail = async () => {
      throw new Error('users unavailable')
    }
    await assert.rejects(
      () =>
        kitWith(['decrement'], users).authentication.login(
          { email: 'person@example.test', password: 'password123', clientKey: 'ip' },
          sessionGuard()
        ),
      'users unavailable'
    )
  })

  test('a failed refund after a correct password still signs in', async ({ assert }) => {
    const user = await insertUser(kit)
    const result = await kitWith(['decrement']).authentication.login(
      { email: user.email, password: 'password123', clientKey: 'ip' },
      sessionGuard()
    )
    assert.equal(result.account.id, user.id)
  })

  test('a failed client refund keeps the second reservation error', async ({ assert }) => {
    await assert.rejects(
      () =>
        kitWith(['identity reservation', 'decrement']).authentication.login(
          { email: 'person@example.test', password: 'password123', clientKey: 'ip' },
          sessionGuard()
        ),
      'identity budget unavailable'
    )
  })
})
