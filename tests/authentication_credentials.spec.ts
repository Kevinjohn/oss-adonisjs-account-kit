import { RuntimeException } from '@adonisjs/core/exceptions'
import { E_ACCOUNT_KIT_INVALID_ACCESS_DECISION } from '../src/errors.ts'
import { test } from '@japa/runner'
import { useTestApp } from './helpers/app.ts'
import { accessTokenDefaults } from './helpers/access_tokens.ts'
import { insertUser, makeService, tokenFrom, unwrapId } from './helpers/fakes.ts'
import { advanceCredentialRevision, revision } from '../src/credential_revision.ts'
import { transaction } from '../src/db.ts'
import {
  E_INVALID_CREDENTIALS,
  E_ACCOUNT_KIT_INVALID_SESSION,
  E_ACCOUNT_KIT_POST_COMMIT,
  E_ACCOUNT_KIT_USER_NOT_FOUND,
} from '../src/errors.ts'
import { dbTime } from './helpers/db_time.ts'
import { testEngine } from './helpers/dialect.ts'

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

  test('restriction observers run after commit and preserve committed failure meaning', async ({
    assert,
  }) => {
    for (const fail of [false, true]) {
      const user = await insertUser(kit, { email: `observer-${fail}@example.test` })
      let calls = 0
      const failure = new Error('observer unavailable')
      const { account } = makeService(kit, {
        authentication: { strategy: 'session', guard: 'web' },
        async onCredentialsChanged(actor, context) {
          calls++
          assert.equal(actor.id, user.id)
          assert.equal(context.operation, 'access_restriction')
          assert.strictEqual(context.userId, actor.id)
          const row = await kit.db.from('users').where('id', user.id).first()
          assert.isNotNull(row.disabled_at)
          assert.isNotNull(row.credentials_changed_at)
          if (fail) throw failure
        },
      })
      const change = () =>
        account.authentication.changeRestriction({
          userId: String(user.id),
          change: async (_actor, trx) => {
            await trx
              .from('users')
              .where('id', user.id)
              .update({ disabled_at: dbTime(kit) })
          },
        })
      if (fail) {
        try {
          await change()
          assert.fail('Expected a committed observer failure')
        } catch (error) {
          assert.instanceOf(error, E_ACCOUNT_KIT_POST_COMMIT)
          assert.strictEqual((error as Error).cause, failure)
        }
      } else {
        await change()
      }
      assert.equal(calls, 1)
      // eslint-disable-next-line @unicorn/no-await-expression-member -- Assert the result at the call site.
      assert.isNotNull((await kit.db.from('users').where('id', user.id).first()).disabled_at)
    }
  })

  test('a rolled-back restriction does not call the post-commit observer', async ({ assert }) => {
    const user = await insertUser(kit)
    let calls = 0
    const { account } = makeService(kit, {
      authentication: { strategy: 'session', guard: 'web' },
      async onCredentialsChanged() {
        calls++
      },
    })
    await assert.rejects(
      () =>
        account.authentication.changeRestriction({
          userId: user.id,
          change: async (_actor, trx) => {
            await trx
              .from('users')
              .where('id', user.id)
              .update({ disabled_at: dbTime(kit) })
            throw new Error('restriction refused')
          },
        }),
      /restriction refused/
    )
    assert.equal(calls, 0)
    const row = await kit.db.from('users').where('id', user.id).first()
    assert.isNull(row.disabled_at)
    assert.isNull(row.credentials_changed_at)
  })

  test('restriction changes revoke old sessions across service instances', async ({ assert }) => {
    const user = await insertUser(kit)
    const options = {
      authentication: {
        strategy: 'session' as const,
        name: 'web',
        guard: 'web',
        canAccess: async (account: { id: number | string }, trx: import('../src/types.ts').Trx) => {
          const row = await trx.from('users').select('disabled_at').where('id', account.id).first()
          return !row?.disabled_at
        },
      },
    }
    const first = makeService(kit, options).account
    const second = makeService(kit, options).account
    const login = await first.authentication.login(
      { email: user.email, password: 'password123', clientKey: 'ip-1' },
      sessionGuard()
    )
    await second.authentication.changeRestriction({
      userId: user.id,
      change: async (_account, trx) => {
        await trx
          .from('users')
          .where('id', user.id)
          .update({ disabled_at: dbTime(kit) })
      },
    })
    const rejectedEvents: string[] = []
    await assert.rejects(
      () =>
        first.authentication.login(
          { email: user.email, password: 'password123', clientKey: 'ip-2' },
          sessionGuard(rejectedEvents)
        ),
      'Invalid email or password'
    )
    assert.deepEqual(rejectedEvents, [])
    await second.authentication.changeRestriction({
      userId: user.id,
      change: async (_account, trx) => {
        await trx.from('users').where('id', user.id).update({ disabled_at: null })
      },
    })
    await assert.rejects(
      () => first.authentication.current({ userId: user.id, revision: login.credential }),
      'Invalid session'
    )
  })

  test('authentication-only restriction restoration leaves the old token revoked', async ({
    assert,
  }) => {
    const user = await insertUser(kit)
    const { account } = makeService(kit, {
      enabled: [],
      authentication: {
        strategy: 'access_tokens',
        guard: 'api',
        canAccess: async (candidate, trx) => {
          const row = await trx
            .from('users')
            .select('disabled_at')
            .where('id', candidate.id)
            .first()
          return !row?.disabled_at
        },
      },
    })
    let issued = 0
    const guard = {
      strategy: 'access_tokens' as const,
      name: 'api',
      establish: async (id: number | string) => {
        const [tokenId] = await kit.db
          .table('auth_access_tokens')
          .insert({ tokenable_id: id, ...accessTokenDefaults, hash: `issued-${++issued}` })
          .returning('id')
        return unwrapId(tokenId)
      },
      terminate: async () => {},
    }
    const original = await account.authentication.login(
      { email: user.email, password: 'password123', clientKey: 'before' },
      guard
    )
    await account.authentication.current({ userId: user.id, tokenId: original.credential })
    await account.authentication.changeRestriction({
      userId: user.id,
      change: async (_candidate, trx) => {
        await trx
          .from('users')
          .where('id', user.id)
          .update({ disabled_at: dbTime(kit) })
      },
    })
    await account.authentication.changeRestriction({
      userId: user.id,
      change: async (_candidate, trx) => {
        await trx.from('users').where('id', user.id).update({ disabled_at: null })
      },
    })
    const fresh = await account.authentication.login(
      { email: user.email, password: 'password123', clientKey: 'after' },
      guard
    )
    await account.authentication.current({ userId: user.id, tokenId: fresh.credential })
    await assert.rejects(
      () => account.authentication.current({ userId: user.id, tokenId: original.credential }),
      'Invalid session'
    )
  })

  test('a restriction change for an unknown user is reported as not found', async ({ assert }) => {
    let changed = false
    const { account } = makeService(kit, { authentication: { strategy: 'session', guard: 'web' } })
    const error = await account.authentication
      .changeRestriction({
        userId: 987654,
        change: async () => {
          changed = true
        },
      })
      .then(
        () => null,
        (failure: unknown) => failure
      )
    assert.instanceOf(error, E_ACCOUNT_KIT_USER_NOT_FOUND)
    assert.equal((error as InstanceType<typeof E_ACCOUNT_KIT_USER_NOT_FOUND>).status, 404)
    assert.isFalse(changed)
  })

  test('a credential change during provisional session establishment cannot return a usable session', async ({
    assert,
  }) => {
    const user = await insertUser(kit)
    const { account } = makeService(kit, { authentication: { strategy: 'session', guard: 'web' } })
    const events: string[] = []
    const guard = {
      strategy: 'session' as const,
      name: 'web',
      establish: async (_id: number | string, stamp: string | null) => {
        events.push('establish')
        await account.authentication.changeRestriction({ userId: user.id, change: async () => {} })
        return stamp
      },
      terminate: async () => {
        events.push('terminate')
      },
    }
    await assert.rejects(
      () =>
        account.authentication.login(
          { email: user.email, password: 'password123', clientKey: 'ip-1' },
          guard
        ),
      'Invalid email or password'
    )
    assert.deepEqual(events, ['establish', 'terminate'])
  })

  test('a password reset after old-password verification invalidates provisional token issuance', async ({
    assert,
  }) => {
    const user = await insertUser(kit)
    const { account, recorder } = makeService(kit, {
      authentication: { strategy: 'access_tokens', guard: 'api' },
    })
    await account.passwordReset.request({ email: user.email, clientKey: 'reset-client' })
    const proof = tokenFrom(
      recorder.calls.find((call) => call.method === 'passwordResetProvision')?.args[1]
    )
    const events: string[] = []
    const guard = {
      strategy: 'access_tokens' as const,
      name: 'api',
      establish: async () => {
        events.push('issue')
        await account.passwordReset.reset({ token: proof, password: 'replacement123' })
        return 'provisional-token'
      },
      terminate: async () => {
        events.push('delete')
      },
    }
    await assert.rejects(
      () =>
        account.authentication.login(
          { email: user.email, password: 'password123', clientKey: 'ip-1' },
          guard
        ),
      'Invalid email or password'
    )
    assert.deepEqual(events, ['issue', 'delete'])
  })

  test("a token that fails to issue leaves the caller's own token alone", async ({ assert }) => {
    const user = await insertUser(kit)
    const { account } = makeService(kit, {
      authentication: { strategy: 'access_tokens', guard: 'api' },
    })
    const terminated: unknown[] = []
    const failure = new Error('token store unavailable')
    await assert.rejects(
      () =>
        account.authentication.login(
          { email: user.email, password: 'password123', clientKey: 'ip-1' },
          {
            strategy: 'access_tokens',
            name: 'api',
            establish: async () => {
              throw failure
            },
            // Without an argument, the contract revokes the token that authenticated the request.
            terminate: async (...args: unknown[]) => {
              terminated.push(args)
            },
          }
        ),
      /token store unavailable/
    )
    assert.deepEqual(terminated, [])
  })

  test('a reset committed before login verification rejects the old password', async ({
    assert,
  }) => {
    const user = await insertUser(kit)
    const { account, recorder } = makeService(kit, {
      authentication: { strategy: 'access_tokens', guard: 'api' },
    })
    await account.passwordReset.request({ email: user.email, clientKey: 'reset-client' })
    const proof = tokenFrom(
      recorder.calls.find((call) => call.method === 'passwordResetProvision')?.args[1]
    )
    await account.passwordReset.reset({ token: proof, password: 'replacement123' })
    let issued = false
    await assert.rejects(
      () =>
        account.authentication.login(
          { email: user.email, password: 'password123', clientKey: 'ip-1' },
          {
            strategy: 'access_tokens',
            name: 'api',
            establish: async () => {
              issued = true
              return 'token'
            },
            terminate: async () => {},
          }
        ),
      'Invalid email or password'
    )
    assert.isFalse(issued)
  })

  test('revision advances for each change when the clock does not move', async ({ assert }) => {
    const user = await insertUser(kit)
    const { config } = makeService(kit, { authentication: { strategy: 'session', guard: 'web' } })
    const oldNow = Date.now
    Date.now = () => 1_800_000_000_000
    try {
      await transaction(kit.db, async (trx) => {
        await advanceCredentialRevision(trx, config, user.id)
      })
      // eslint-disable-next-line @unicorn/no-await-expression-member -- Assert the result at the call site.
      const first = (await kit.db.from('users').where('id', user.id).first()).credentials_changed_at
      await transaction(kit.db, async (trx) => {
        await advanceCredentialRevision(trx, config, user.id)
      })
      const second =
        // eslint-disable-next-line @unicorn/no-await-expression-member -- Assert the result at the call site.
        (await kit.db.from('users').where('id', user.id).first()).credentials_changed_at
      assert.isAbove(new Date(second).getTime(), new Date(first).getTime())
    } finally {
      Date.now = oldNow
    }
  })

  test('revision keeps milliseconds on the sqlite3 client', async ({ assert }) => {
    const user = await insertUser(kit)
    const { config } = makeService(kit, { authentication: { strategy: 'session', guard: 'web' } })
    const oldNow = Date.now
    Date.now = () => 1_800_000_000_000
    const advance = () =>
      transaction(kit.db, async (trx) => {
        Object.assign(trx.dialect, { name: 'sqlite3' })
        await advanceCredentialRevision(trx, config, user.id)
        return revision(trx, config, user.id)
      })
    try {
      const first = await advance()
      const second = await advance()
      assert.notEqual(second, first)
    } finally {
      Date.now = oldNow
    }
  }).skip(testEngine !== 'sqlite', 'Stubs the other SQLite client name')

  test('revision advances on a column without fractional seconds', async ({ assert }) => {
    const user = await insertUser(kit)
    const { config } = makeService(kit, { authentication: { strategy: 'session', guard: 'web' } })
    const oldNow = Date.now
    Date.now = () => 1_800_000_000_000
    const advance = () =>
      transaction(kit.db, async (trx) => {
        // Stands in for a MySQL TIMESTAMP(0) column: the stored value has whole seconds only.
        Object.assign(trx.dialect, { name: 'postgres', dateTimeFormat: 'yyyy-MM-dd HH:mm:ss' })
        await advanceCredentialRevision(trx, config, user.id)
        return revision(trx, config, user.id)
      })
    try {
      const first = await advance()
      const second = await advance()
      assert.isAbove(Date.parse(second!), Date.parse(first!))
    } finally {
      Date.now = oldNow
    }
  }).skip(testEngine !== 'sqlite', 'Stubs a second-precision dialect format')

  test('token guard revokes all user tokens in the same transaction as a password change', async ({
    assert,
  }) => {
    const user = await insertUser(kit)
    const { account } = makeService(kit, {
      authentication: { strategy: 'access_tokens', guard: 'api' },
    })
    await kit.db.table('auth_access_tokens').insert([
      { tokenable_id: user.id, ...accessTokenDefaults, hash: 'one' },
      { tokenable_id: user.id, ...accessTokenDefaults, hash: 'two' },
    ])
    await account.emailPasswordManagement.changePassword({
      actorId: user.id,
      currentPassword: 'password123',
      newPassword: 'replacement123',
    })
    assert.lengthOf(await kit.db.from('auth_access_tokens').where('tokenable_id', user.id), 0)
    assert.isNotNull(
      // eslint-disable-next-line @unicorn/no-await-expression-member -- Assert the result at the call site.
      (await kit.db.from('users').where('id', user.id).first()).credentials_changed_at
    )
  })

  test('a token authenticated before revocation cannot pass a later protected access check', async ({
    assert,
  }) => {
    const user = await insertUser(kit)
    const { account } = makeService(kit, {
      authentication: { strategy: 'access_tokens', guard: 'api' },
    })
    const [inserted] = await kit.db
      .table('auth_access_tokens')
      .insert({ tokenable_id: user.id, ...accessTokenDefaults, hash: 'authenticated-token' })
      .returning('id')
    const tokenId = unwrapId(inserted)
    await assert.rejects(
      () => account.authentication.current({ userId: user.id }),
      'Invalid session'
    )
    await account.authentication.current({ userId: user.id, tokenId })
    await account.emailPasswordManagement.changePassword({
      actorId: user.id,
      currentPassword: 'password123',
      newPassword: 'replacement123',
    })
    await assert.rejects(
      () => account.authentication.current({ userId: user.id, tokenId }),
      'Invalid session'
    )
  })

  test('failed credential follow-up rolls back password, token deletion, and revision', async ({
    assert,
  }) => {
    const user = await insertUser(kit)
    await kit.db
      .table('auth_access_tokens')
      .insert({ tokenable_id: user.id, ...accessTokenDefaults, hash: 'one' })
    const { account } = makeService(kit, {
      authentication: { strategy: 'access_tokens', guard: 'api' },
      onCredentialsChangedTransaction: async (_account, _context, trx) => {
        const inside = await trx.from('users').where('id', user.id).first()
        assert.isNotNull(inside.credentials_changed_at)
        assert.lengthOf(await trx.from('auth_access_tokens').where('tokenable_id', user.id), 0)
        throw new Error('abort')
      },
    })
    await assert.rejects(
      () =>
        account.emailPasswordManagement.changePassword({
          actorId: user.id,
          currentPassword: 'password123',
          newPassword: 'replacement123',
        }),
      'abort'
    )
    assert.lengthOf(await kit.db.from('auth_access_tokens').where('tokenable_id', user.id), 1)
    // eslint-disable-next-line @unicorn/no-await-expression-member -- Assert the result at the call site.
    assert.isNull((await kit.db.from('users').where('id', user.id).first()).credentials_changed_at)
    assert.isTrue(
      await kit.db.transaction((trx) =>
        makeService(kit).users.verifyPassword(user.id, 'password123', trx)
      )
    )
  })

  test('restriction callback and revocation roll back together', async ({ assert }) => {
    const user = await insertUser(kit)
    await kit.db
      .table('auth_access_tokens')
      .insert({ tokenable_id: user.id, ...accessTokenDefaults, hash: 'rollback-token' })
    const { account } = makeService(kit, {
      authentication: { strategy: 'access_tokens', guard: 'api' },
      onCredentialsChangedTransaction: async (_account, _context, trx) => {
        const inside = await trx.from('users').where('id', user.id).first()
        assert.isNotNull(inside.credentials_changed_at)
        assert.lengthOf(await trx.from('auth_access_tokens').where('tokenable_id', user.id), 0)
        throw new Error('abort')
      },
    })
    await assert.rejects(
      () =>
        account.authentication.changeRestriction({
          userId: user.id,
          change: async (_account, trx) => {
            await trx
              .from('users')
              .where('id', user.id)
              .update({ disabled_at: dbTime(kit) })
          },
        }),
      'abort'
    )
    const row = await kit.db.from('users').where('id', user.id).first()
    assert.isNull(row.disabled_at)
    assert.isNull(row.credentials_changed_at)
    assert.lengthOf(await kit.db.from('auth_access_tokens').where('tokenable_id', user.id), 1)
  })

  for (const strategy of ['session', 'access_tokens'] as const) {
    test(`inactive email replacement revokes existing ${strategy} credentials`, async ({
      assert,
    }) => {
      const user = await insertUser(kit, { verified: false })
      const { account } = makeService(kit, {
        authentication: { strategy, guard: strategy === 'session' ? 'web' : 'api' },
      })
      const [inserted] =
        strategy === 'access_tokens'
          ? await kit.db
              .table('auth_access_tokens')
              .insert({
                tokenable_id: user.id,
                ...accessTokenDefaults,
                hash: 'email-correction-token',
              })
              .returning('id')
          : [undefined]
      const tokenId = inserted === undefined ? undefined : unwrapId(inserted)
      await account.emailPasswordManagement.requestEmailChange({
        actorId: user.id,
        currentPassword: 'password123',
        newEmail: `corrected-${user.id}@example.test`,
      })
      const row = await kit.db.from('users').where('id', user.id).first()
      assert.equal(row.email, `corrected-${user.id}@example.test`)
      assert.isNotNull(row.credentials_changed_at)
      if (strategy === 'session') {
        await assert.rejects(
          () => account.authentication.current({ userId: user.id, revision: null }),
          'Invalid session'
        )
      } else {
        assert.lengthOf(await kit.db.from('auth_access_tokens').where('tokenable_id', user.id), 0)
        await assert.rejects(
          () => account.authentication.current({ userId: user.id, tokenId }),
          'Invalid session'
        )
      }
    })

    test(`confirmed email change revokes existing ${strategy} credentials`, async ({ assert }) => {
      const user = await insertUser(kit)
      const { account, recorder } = makeService(kit, {
        authentication: { strategy, guard: strategy === 'session' ? 'web' : 'api' },
      })
      const [inserted] =
        strategy === 'access_tokens'
          ? await kit.db
              .table('auth_access_tokens')
              .insert({
                tokenable_id: user.id,
                ...accessTokenDefaults,
                hash: 'confirmed-email-token',
              })
              .returning('id')
          : [undefined]
      const tokenId = inserted === undefined ? undefined : unwrapId(inserted)
      await account.emailPasswordManagement.requestEmailChange({
        actorId: user.id,
        currentPassword: 'password123',
        newEmail: `confirmed-${user.id}@example.test`,
      })
      const proof = tokenFrom(
        recorder.calls.find((call) => call.method === 'emailChangeProvision')?.args[2]
      )
      if (strategy === 'session')
        await account.authentication.current({ userId: user.id, revision: null })
      else await account.authentication.current({ userId: user.id, tokenId })
      await account.emailPasswordManagement.completeEmailChange({ token: proof })
      const row = await kit.db.from('users').where('id', user.id).first()
      assert.equal(row.email, `confirmed-${user.id}@example.test`)
      assert.isNotNull(row.credentials_changed_at)
      if (strategy === 'session') {
        await assert.rejects(
          () => account.authentication.current({ userId: user.id, revision: null }),
          'Invalid session'
        )
      } else {
        assert.lengthOf(await kit.db.from('auth_access_tokens').where('tokenable_id', user.id), 0)
        await assert.rejects(
          () => account.authentication.current({ userId: user.id, tokenId }),
          'Invalid session'
        )
      }
    })
  }
})

test.group('authentication policy result contract', (group) => {
  const kit = useTestApp(group)
  const callbackFault = new Error('policy callback failed')
  const cases: Array<{ name: string; value?: unknown; error?: Error }> = [
    { name: 'true', value: true },
    { name: 'false', value: false },
    { name: 'truthy string', value: 'private policy result' },
    { name: 'truthy object', value: {} },
    { name: 'falsy string', value: '' },
    { name: 'zero', value: 0 },
    { name: 'null', value: null },
    { name: 'undefined', value: undefined },
    { name: 'callback throw', error: callbackFault },
  ]

  for (const boundary of ['login', 'current', 'issuance'] as const) {
    for (const policy of cases) {
      test(`${boundary} preserves the ${policy.name} outcome`, async ({ assert }) => {
        const user = await insertUser(kit)
        let provisional = false
        let terminated = false
        let policyChecks = 0
        const { account } = makeService(kit, {
          minRequestMs: 0,
          authentication: {
            strategy: 'access_tokens',
            guard: 'api',
            canAccess: async () => {
              policyChecks++
              if (boundary === 'issuance' && !provisional) return true
              if (policy.error) throw policy.error
              return policy.value as never
            },
          },
        })
        const [inserted] = await kit.db
          .table('auth_access_tokens')
          .insert({ tokenable_id: user.id, ...accessTokenDefaults, hash: 'existing-credential' })
          .returning('id')
        const existingId = unwrapId(inserted)
        const guard = {
          strategy: 'access_tokens' as const,
          name: 'api',
          establish: async () => {
            provisional = true
            const [token] = await kit.db
              .table('auth_access_tokens')
              .insert({
                tokenable_id: user.id,
                ...accessTokenDefaults,
                hash: 'provisional-credential',
              })
              .returning('id')
            return unwrapId(token)
          },
          terminate: async (id?: number | string) => {
            terminated = true
            assert.isDefined(id)
            await kit.db.from('auth_access_tokens').where('id', id!).delete()
          },
        }
        const result = await (
          boundary === 'current'
            ? account.authentication.current({ userId: user.id, tokenId: existingId })
            : account.authentication.login(
                { email: user.email, password: 'password123', clientKey: 'policy' },
                guard
              )
        ).then(
          (value) => ({ value, error: undefined }),
          (error: unknown) => ({ value: undefined, error })
        )
        if (policy.value === true) {
          assert.isUndefined(result.error)
          assert.isDefined(result.value)
        } else {
          assert.isUndefined(result.value)
          if (policy.error) assert.strictEqual(result.error, callbackFault)
          else if (policy.value === false) {
            assert.instanceOf(
              result.error,
              boundary === 'current' ? E_ACCOUNT_KIT_INVALID_SESSION : E_INVALID_CREDENTIALS
            )
          } else {
            assert.instanceOf(result.error, RuntimeException)
            assert.instanceOf(result.error, E_ACCOUNT_KIT_INVALID_ACCESS_DECISION)
            assert.notInstanceOf(result.error, E_INVALID_CREDENTIALS)
            assert.notInstanceOf(result.error, E_ACCOUNT_KIT_INVALID_SESSION)
            assert.equal(
              (result.error as Error).message,
              'account_kit: canAccess must resolve to a boolean'
            )
          }
        }
        assert.equal(
          policyChecks,
          boundary === 'current' || (boundary === 'login' && policy.value !== true) ? 1 : 2
        )
        assert.equal(
          provisional,
          boundary === 'issuance' || (boundary === 'login' && policy.value === true)
        )
        assert.equal(terminated, boundary === 'issuance' && policy.value !== true)
        assert.isNotNull(await kit.db.from('auth_access_tokens').where('id', existingId).first())
        const expectedRows = policy.value === true && boundary !== 'current' ? 2 : 1
        assert.lengthOf(
          await kit.db.from('auth_access_tokens').where('tokenable_id', user.id),
          expectedRows
        )
      })
    }
  }

  for (const value of ['malformed truthy', 0]) {
    test(`post-issuance ${String(value)} and cleanup failure preserve both causes`, async ({
      assert,
    }) => {
      const user = await insertUser(kit)
      let issuedId: number | string | undefined
      const cleanupFault = new Error('credential termination failed')
      const { account } = makeService(kit, {
        minRequestMs: 0,
        authentication: {
          strategy: 'access_tokens',
          guard: 'api',
          canAccess: async () => (issuedId === undefined ? true : (value as never)),
        },
      })
      const error = await account.authentication
        .login(
          { email: user.email, password: 'password123', clientKey: 'cleanup-failure' },
          {
            strategy: 'access_tokens',
            name: 'api',
            establish: async () => {
              const [token] = await kit.db
                .table('auth_access_tokens')
                .insert({
                  tokenable_id: user.id,
                  ...accessTokenDefaults,
                  hash: 'cleanup-failed-token',
                })
                .returning('id')
              issuedId = unwrapId(token)
              return issuedId
            },
            terminate: async (credential) => {
              assert.equal(credential, issuedId)
              throw cleanupFault
            },
          }
        )
        .catch((caught: unknown) => caught)
      assert.instanceOf(error, AggregateError)
      const causes = (error as AggregateError).errors
      assert.lengthOf(causes, 2)
      assert.instanceOf(causes[0], RuntimeException)
      assert.instanceOf(causes[0], E_ACCOUNT_KIT_INVALID_ACCESS_DECISION)
      assert.equal(causes[0].message, 'account_kit: canAccess must resolve to a boolean')
      assert.strictEqual(causes[1], cleanupFault)
      assert.isNotNull(await kit.db.from('auth_access_tokens').where('id', issuedId!).first())
    })
  }
})
