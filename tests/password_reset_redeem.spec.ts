import { DateTime } from 'luxon'
import { test } from '@japa/runner'
import { resolveConfig as defineConfig } from '../src/config.ts'
import { generateToken, hashToken } from '../src/tokens.ts'
import {
  E_ACCOUNT_KIT_DELIVERY,
  E_ACCOUNT_KIT_INVALID_INPUT,
  E_ACCOUNT_KIT_INVALID_TOKEN,
  E_ACCOUNT_KIT_POST_COMMIT,
  E_ACCOUNT_KIT_THROTTLED,
} from '../src/errors.ts'
import type { AccountKitConfig } from '../src/types.ts'
import { bootTestApp, useTestApp } from './helpers/app.ts'
import {
  accountKit,
  insertUser,
  makeConfig,
  makeNotify,
  makeService,
  makeUsersAdapter,
  tokenFrom,
} from './helpers/fakes.ts'
import { resetSchema } from './helpers/schema.ts'
import { locksRows } from './helpers/dialect.ts'
import { raceTokenUses } from './helpers/lock_coordination.ts'
import { dbTime } from './helpers/db_time.ts'
test.group('passwordReset.reset', (group) => {
  const kit = useTestApp(group)

  const service = (overrides: Partial<AccountKitConfig> = {}, users?: AccountKitConfig['users']) =>
    makeService(kit, { minRequestMs: 0, users, ...overrides }).account

  async function issue(options: { verified?: boolean; password?: string | null } = {}) {
    const email = 'person@example.test'
    await insertUser(kit, { password: options.password, verified: options.verified !== false })
    const recorder = makeNotify()
    const account = service({ notify: recorder.notify })
    await account.passwordReset.request({ email, clientKey: 'reset-fixture' })
    const token = tokenFrom(recorder.calls[0].args[1])
    const user = await kit.db.from('users').first()
    return { account, token, user, recorder }
  }

  async function storedPassword(): Promise<string | null> {
    const row = await kit.db.from('users').first()
    return row.password
  }

  test('consumes a token, hashes the new password, and returns a reloaded user', async ({
    assert,
  }) => {
    const { account, token, user } = await issue()
    const result = await account.passwordReset.reset({ token, password: 'new-password123' })
    const stored = await kit.db.from('users').where('id', user.id).first()
    assert.equal(result.id, user.id)
    assert.isTrue(result.hasPassword)
    assert.notEqual(stored.password, 'new-password123')
    assert.isTrue(await kit.hash.verify(stored.password, 'new-password123'))
    assert.lengthOf(await kit.db.from('password_reset_tokens'), 0)
  })

  test('applies the shared new-password policy without consuming a rejected proof', async ({
    assert,
  }) => {
    const { token } = await issue()
    const account = service({ passwordPolicy: { mixedCase: true, numbers: true, minScore: 3 } })
    await assert.rejects(
      () => account.passwordReset.reset({ token, password: 'password123' }),
      E_ACCOUNT_KIT_INVALID_INPUT
    )
    assert.lengthOf(await kit.db.from('password_reset_tokens'), 1)
    await account.passwordReset.reset({ token, password: 'LongerPassword12345' })
  })

  test('expired, reused, and malformed tokens cannot change the password', async ({ assert }) => {
    const { account, token, user } = await issue()
    const original = user.password
    await kit.db
      .from('password_reset_tokens')
      .update({ expires_at: dbTime(kit, DateTime.utc().minus({ minute: 1 })) })
    await assert.rejects(
      () => account.passwordReset.reset({ token, password: 'new-password123' }),
      E_ACCOUNT_KIT_INVALID_TOKEN
    )
    await assert.rejects(
      () => account.passwordReset.reset({ token: 'bad', password: 'new-password123' }),
      E_ACCOUNT_KIT_INVALID_TOKEN
    )
    await assert.rejects(
      () => account.passwordReset.reset({ token: null as never, password: 'new-password123' }),
      E_ACCOUNT_KIT_INVALID_TOKEN
    )
    await assert.rejects(
      () => account.passwordReset.reset({ token: generateToken(), password: 'new-password123' }),
      E_ACCOUNT_KIT_INVALID_TOKEN
    )
    assert.equal(await storedPassword(), original)
    await kit.db
      .from('password_reset_tokens')
      .update({ expires_at: dbTime(kit, DateTime.utc().plus({ minute: 1 })) })
    await account.passwordReset.reset({ token, password: 'new-password123' })
    await assert.rejects(
      () => account.passwordReset.reset({ token, password: 'another-password' }),
      E_ACCOUNT_KIT_INVALID_TOKEN
    )
    assert.notEqual(await storedPassword(), original)
    assert.isFalse(await kit.hash.verify((await storedPassword())!, 'another-password'))
  })

  test('password validation runs first and accepts its length boundaries', async ({ assert }) => {
    const { account, token, user } = await issue()
    for (const password of [null, 123, '1234567', 'x'.repeat(257)]) {
      await assert.rejects(
        () => account.passwordReset.reset({ token: 'bad', password: password as never }),
        E_ACCOUNT_KIT_INVALID_INPUT
      )
    }
    assert.equal(await storedPassword(), user.password)
    await account.passwordReset.reset({ token, password: '12345678' })
    assert.isTrue(await kit.hash.verify((await storedPassword())!, '12345678'))
  })

  test('accepts a 256-unit password without changing its bytes', async ({ assert }) => {
    const { account, token } = await issue()
    const password = '😀'.repeat(128)
    await account.passwordReset.reset({ token, password })
    assert.isTrue(await kit.hash.verify((await storedPassword())!, password))
  })

  test('prior-email and deleted-user tokens are rejected', async ({ assert }) => {
    const { account, token, user } = await issue()
    await kit.db.from('users').where('id', user.id).update({ email: 'changed@example.test' })
    await assert.rejects(
      () => account.passwordReset.reset({ token, password: 'new-password123' }),
      E_ACCOUNT_KIT_INVALID_TOKEN
    )
    assert.equal(await storedPassword(), user.password)
    await kit.db.from('users').where('id', user.id).delete()
    await assert.rejects(
      () => account.passwordReset.reset({ token, password: 'new-password123' }),
      E_ACCOUNT_KIT_INVALID_TOKEN
    )
  })

  test('a stale user lookup rolls back token consumption', async ({ assert }) => {
    const { token } = await issue()
    const users = makeUsersAdapter(kit.db, kit.hash)
    const account = service({}, { ...users, findById: async () => null })
    await assert.rejects(
      () => account.passwordReset.reset({ token, password: 'new-password123' }),
      E_ACCOUNT_KIT_INVALID_TOKEN
    )
    assert.lengthOf(await kit.db.from('password_reset_tokens'), 1)
  })

  test('two independent reset transactions allow only one use', async ({ assert }) => {
    const { account, token, user } = await issue()
    const originalPassword = user.password
    const passwords = ['first-password', 'second-password']
    const results = await raceTokenUses(kit, assert, 'password_reset_tokens', [
      () => account.passwordReset.reset({ token, password: passwords[0] }),
      () => account.passwordReset.reset({ token, password: passwords[1] }),
    ])
    const winner = results.findIndex((result) => result.status === 'fulfilled')
    assert.isAtLeast(winner, 0)
    const rejected = results[1 - winner]
    if (rejected.status !== 'rejected') throw new Error('Both password reset attempts succeeded')
    assert.instanceOf(rejected.reason, E_ACCOUNT_KIT_INVALID_TOKEN)
    assert.equal(rejected.reason.code, 'E_ACCOUNT_KIT_INVALID_TOKEN')
    assert.equal(rejected.reason.status, 400)
    assert.lengthOf(await kit.db.from('password_reset_tokens'), 0)
    const stored = await kit.db.from('users').where('id', user.id).first()
    assert.notEqual(stored.password, originalPassword)
    assert.isTrue(await kit.hash.verify(stored.password, passwords[winner]))
  })

  test('adapter failure rolls back token consumption and password change', async ({ assert }) => {
    const { token, user } = await issue()
    const users = makeUsersAdapter(kit.db, kit.hash)
    const failure = new Error('setPassword failed')
    let callbackCalls = 0
    const emailChange = {
      tokenable_id: user.id,
      email: 'next@example.test',
      hash: hashToken(generateToken()),
      expires_at: dbTime(kit, DateTime.utc().plus({ hour: 1 })),
      created_at: dbTime(kit, DateTime.utc()),
    }
    await kit.db.table('email_verification_tokens').insert(emailChange)
    const emailChangeRows = await kit.db.from('email_verification_tokens')
    const account = service(
      {
        onCredentialsChanged: async () => {
          callbackCalls++
        },
      },
      {
        ...users,
        setPassword: async (id, password, trx) => {
          await users.setPassword(id, password, trx)
          throw failure
        },
      }
    )
    await assert.rejects(
      () => account.passwordReset.reset({ token, password: 'new-password123' }),
      failure.message
    )
    assert.equal(await storedPassword(), user.password)
    assert.lengthOf(await kit.db.from('password_reset_tokens'), 1)
    assert.deepEqual(await kit.db.from('email_verification_tokens'), emailChangeRows)
    assert.equal(callbackCalls, 0)
  })

  test('social-only unverified account gains its first password and verification; pending email change is removed', async ({
    assert,
  }) => {
    const { account, token, user } = await issue({ verified: false, password: null })
    await kit.db.table('email_verification_tokens').insert({
      tokenable_id: user.id,
      email: 'next@example.test',
      hash: hashToken(generateToken()),
      expires_at: dbTime(kit, DateTime.utc().plus({ hour: 1 })),
      created_at: dbTime(kit, DateTime.utc()),
    })
    const result = await account.passwordReset.reset({ token, password: 'new-password123' })
    assert.isTrue(result.hasPassword)
    assert.isNotNull(result.emailVerifiedAt)
    assert.isTrue(await kit.hash.verify((await storedPassword())!, 'new-password123'))
    assert.lengthOf(await kit.db.from('email_verification_tokens'), 0)
  })

  test('password reset confirms an active account without a pending or confirmed address', async ({
    assert,
  }) => {
    const email = 'jessica.jones@example.test'
    const user = await insertUser(kit, { email })
    await kit.db.from('users').where('id', user.id).update({ email_verified_at: null })
    const { account, recorder } = makeService(kit, { minRequestMs: 0 })
    await account.passwordReset.request({ email, clientKey: 'fixture' })
    const token = tokenFrom(recorder.calls[0].args[1])

    const result = await account.passwordReset.reset({ token, password: 'NewPassword123' })
    assert.equal(result.email, email)
    assert.isNull(result.unverifiedEmail)
    assert.isNotNull(result.emailVerifiedAt)
    const persisted = await kit.db.from('users').where('id', user.id).firstOrFail()
    assert.isNotNull(persisted.email_verified_at)
  })

  test('post-commit callback receives the reloaded user once', async ({ assert }) => {
    const { token } = await issue({ verified: false, password: null })
    const calls: unknown[] = []
    const account = service({
      onCredentialsChanged: async (user) => {
        calls.push(user)
      },
    })
    const result = await account.passwordReset.reset({ token, password: 'new-password123' })
    assert.deepEqual(calls, [result])
    assert.isTrue(result.hasPassword)
    assert.isNotNull(result.emailVerifiedAt)
  })

  test('credential callback runs once after a contended DELETE-journal commit', async ({
    assert,
  }) => {
    const customKit = await bootTestApp({ sqlitePoolMax: 2 })
    let reader: Awaited<ReturnType<typeof customKit.db.transaction>> | undefined
    let native:
      | {
          inTransaction: boolean
          exec(sql: string): void
          pragma(statement: string, options?: { simple: true }): number | string
        }
      | undefined
    let knexTransaction:
      | {
          on(
            event: 'query-error',
            listener: (error: unknown, query: { sql?: string }) => void
          ): void
          off(
            event: 'query-error',
            listener: (error: unknown, query: { sql?: string }) => void
          ): void
          connection?: typeof native
        }
      | undefined
    let readerReleased = false
    let calls = 0
    let observedCommitted = false
    let commitBusyObserved = false
    let signalCommitBusy!: () => void
    let failCommitBusy!: (error: Error) => void
    const commitBusy = new Promise<void>((resolve, reject) => {
      signalCommitBusy = resolve
      failCommitBusy = reject
    })
    void commitBusy.catch(() => {})
    let timeout: ReturnType<typeof setTimeout> | undefined
    let resetOperation: Promise<unknown> | undefined
    const queryErrorListeners: Array<{
      emitter: NonNullable<typeof knexTransaction>
      listener: (error: unknown, query: { sql?: string }) => void
    }> = []
    try {
      await resetSchema(customKit)
      await customKit.db.rawQuery('PRAGMA journal_mode = DELETE').exec()
      const email = 'person@example.test'
      const token = generateToken()
      await customKit.db.table('users').insert({
        email,
        password: await customKit.hash.make('password123'),
        email_verified_at: dbTime(kit, DateTime.utc()),
        created_at: dbTime(kit, DateTime.utc()),
      })
      const user = await customKit.db.from('users').first()
      await customKit.db.table('password_reset_tokens').insert({
        tokenable_id: user.id,
        email,
        hash: hashToken(token),
        expires_at: dbTime(kit, DateTime.utc().plus({ hour: 1 })),
        created_at: dbTime(kit, DateTime.utc()),
      })
      reader = await customKit.db.transaction()
      await reader.from('password_reset_tokens').first()
      const users = makeUsersAdapter(customKit.db, customKit.hash)
      const config = defineConfig(
        makeConfig({
          minRequestMs: 0,
          users: {
            ...users,
            async setPassword(id, password, trx) {
              knexTransaction = trx.getWriteClient() as unknown as NonNullable<
                typeof knexTransaction
              >
              native = (await trx.getWriteClient().client.acquireConnection()) as typeof native
              const onQueryError = (error: unknown, query: { sql?: string }) => {
                const code = (error as { code?: string } | null)?.code
                if (
                  /^\s*commit\b/i.test(query.sql ?? '') &&
                  (code === 'SQLITE_BUSY' || code === 'SQLITE_BUSY_SNAPSHOT')
                ) {
                  commitBusyObserved = true
                  signalCommitBusy()
                }
              }
              knexTransaction.on('query-error', onQueryError)
              queryErrorListeners.push({ emitter: knexTransaction, listener: onQueryError })
              await users.setPassword(id, password, trx)
            },
          },
          onCredentialsChanged: async () => {
            calls++
            const row = await customKit.db.from('users').first()
            observedCommitted =
              readerReleased &&
              native?.inTransaction === false &&
              native?.pragma('busy_timeout', { simple: true }) === 5000 &&
              (await customKit.hash.verify(row.password, 'new-password123'))
          },
        })
      )
      const account = accountKit(customKit, config)
      timeout = setTimeout(
        () => failCommitBusy(new Error('DELETE-journal COMMIT never reported SQLITE_BUSY')),
        5000
      )
      const reset = account.passwordReset.reset({ token, password: 'new-password123' })
      resetOperation = reset
      void reset.then(
        () => {
          if (!commitBusyObserved)
            failCommitBusy(new Error('Password reset completed before a busy COMMIT was observed'))
        },
        (error) => {
          if (!commitBusyObserved)
            failCommitBusy(error instanceof Error ? error : new Error(String(error)))
        }
      )
      await commitBusy
      await reader.commit()
      readerReleased = true
      await reset
      assert.equal(calls, 1)
      assert.isTrue(observedCommitted)
    } finally {
      if (timeout) clearTimeout(timeout)
      for (const { emitter, listener } of queryErrorListeners) emitter.off('query-error', listener)
      if (reader && !reader.isCompleted) await reader.rollback()
      if (resetOperation) await resetOperation.catch(() => {})
      if (native?.inTransaction) native.exec('ROLLBACK')
      await customKit.close()
    }
  })
    .skip(locksRows, 'SQLite serializes writers instead of locking rows')
    .timeout(8000)

  test('reset attempts notices and lifecycle once after verified COMMIT listener failure', async ({
    assert,
  }) => {
    const { account: unused, token, user } = await issue()
    void unused
    const failure = new Error('reset listener failed')
    const calls: string[] = []
    const account = service({
      onCredentialsChangedTransaction: async (_current, _context, trx) => {
        trx.on('commit', () => {
          throw failure
        })
      },
      notify: {
        ...makeNotify().notify,
        passwordResetCompleted: async () => {
          calls.push('notice')
        },
      },
      onLifecycleNotification: async () => {
        calls.push('lifecycle')
      },
    })
    try {
      await account.passwordReset.reset({ token, password: 'new-password123' })
      assert.fail('expected committed failure')
    } catch (error) {
      assert.instanceOf(error, E_ACCOUNT_KIT_POST_COMMIT)
      assert.equal((error as InstanceType<typeof E_ACCOUNT_KIT_POST_COMMIT>).cause, failure)
    }
    assert.deepEqual(calls, ['notice', 'lifecycle'])
    const row = await kit.db.from('users').where('id', user.id).first()
    assert.isTrue(await kit.hash.verify(row.password, 'new-password123'))
    assert.lengthOf(await kit.db.from('password_reset_tokens'), 0)
  })

  test('post-commit failure preserves the changed password and reports its cause', async ({
    assert,
  }) => {
    const { token } = await issue()
    const failure = new Error('callback failed')
    const account = service({
      onCredentialsChanged: async () => {
        throw failure
      },
    })
    try {
      await account.passwordReset.reset({ token, password: 'new-password123' })
      assert.fail('expected E_ACCOUNT_KIT_POST_COMMIT')
    } catch (error) {
      assert.instanceOf(error, E_ACCOUNT_KIT_POST_COMMIT)
      assert.equal((error as InstanceType<typeof E_ACCOUNT_KIT_POST_COMMIT>).cause, failure)
    }
    assert.isTrue(await kit.hash.verify((await storedPassword())!, 'new-password123'))
    assert.lengthOf(await kit.db.from('password_reset_tokens'), 0)
  })

  test('passwordResetCompleted failure reports E_ACCOUNT_KIT_DELIVERY after the password reset commits', async ({
    assert,
  }) => {
    const { token } = await issue()
    const failure = new Error('passwordResetCompleted failed')
    let lifecycleCalls = 0
    const account = service({
      notify: {
        ...makeNotify().notify,
        async passwordResetCompleted() {
          throw failure
        },
      },
      onLifecycleNotification: async () => {
        lifecycleCalls++
      },
    })
    try {
      await account.passwordReset.reset({ token, password: 'new-password123' })
      assert.fail('expected delivery error')
    } catch (error) {
      assert.instanceOf(error, E_ACCOUNT_KIT_DELIVERY)
      assert.equal((error as InstanceType<typeof E_ACCOUNT_KIT_DELIVERY>).cause, failure)
    }
    assert.equal(lifecycleCalls, 1)
    const row = await kit.db.from('users').first()
    assert.isTrue(await kit.hash.verify(row.password, 'new-password123'))
    assert.lengthOf(await kit.db.from('password_reset_tokens'), 0)
  })
})

test.group('password reset on a partial social schema', () => {
  test('clears retained social state with social sign-in disabled')
    .with([
      { missing: 'social_sensitive_proofs', retained: 'social_transactions' },
      { missing: 'social_transactions', retained: 'social_sensitive_proofs' },
    ])
    .run(async ({ assert }, { missing, retained }) => {
      const kit = await bootTestApp()
      try {
        await resetSchema(kit)
        const email = 'diana.prince@example.test'
        const user = await insertUser(kit, { email, verified: true })
        const { account, recorder } = makeService(kit, {
          enabled: ['passwordReset'],
          minRequestMs: 0,
        })
        await kit.db.table(retained).insert({
          user_id: user.id,
          hash: hashToken(generateToken()),
          purpose: 'password_change',
          created_at: dbTime(kit),
          expires_at: dbTime(kit, DateTime.utc().plus({ hours: 1 })),
          ...(retained === 'social_transactions'
            ? { provider: 'google', intent: 'reauth', client_challenge: 'c'.repeat(43) }
            : {}),
        })
        await kit.db.connection().schema.dropTable(missing)
        await account.passwordReset.request({ email, clientKey: 'reset-fixture' })
        const token = tokenFrom(recorder.calls[0].args[1])

        const reset = await account.passwordReset.reset({ token, password: 'new-password123' })

        assert.equal(reset.id, user.id)
        assert.lengthOf(await kit.db.from(retained).where('user_id', user.id), 0)
        assert.lengthOf(await kit.db.from('password_reset_tokens'), 0)
        assert.isFalse(await kit.db.connection().schema.hasTable(missing))
      } finally {
        await kit.close()
      }
    })
})

test.group('password reset with social sign-in disabled', (group) => {
  const kit = useTestApp(group)

  test('deletes pending social identities kept while social sign-in was off', async ({
    assert,
  }) => {
    const email = 'diana.prince@example.test'
    const user = await insertUser(kit, { email, verified: false })
    const now = dbTime(kit)
    const identity = { email, email_verified: true, created_at: now, updated_at: now }
    await kit.db.table('social_identities').insert([
      { ...identity, user_id: user.id, provider: 'github', provider_user_id: 'gh-pending' },
      {
        ...identity,
        user_id: user.id,
        provider: 'google',
        provider_user_id: 'g-confirmed',
        confirmed_at: now,
      },
    ])
    const { account, recorder } = makeService(kit, {
      enabled: ['passwordReset'],
      minRequestMs: 0,
    })
    await account.passwordReset.request({ email, clientKey: 'reset-fixture' })
    const token = tokenFrom(recorder.calls[0].args[1])

    await account.passwordReset.reset({ token, password: 'new-password123' })

    const remaining = await kit.db.from('social_identities').where('user_id', user.id)
    assert.deepEqual(
      remaining.map((row) => row.provider_user_id),
      ['g-confirmed']
    )
  })
})

test.group('password reset issuance and redemption boundaries', (group) => {
  const kit = useTestApp(group)

  test('exhausting request issuance does not prevent redeeming the latest valid token', async ({
    assert,
  }) => {
    await insertUser(kit)
    const recorder = makeNotify()
    const { account } = makeService(kit, {
      minRequestMs: 0,
      throttle: { requests: 1, duration: '1h' },
      notify: recorder.notify,
    })

    await account.passwordReset.request({ email: 'person@example.test', clientKey: 'first' })
    const token = tokenFrom(recorder.calls[0].args[1])
    await assert.rejects(
      () => account.passwordReset.request({ email: 'person@example.test', clientKey: 'second' }),
      E_ACCOUNT_KIT_THROTTLED
    )

    const resetUser = await account.passwordReset.reset({ token, password: 'new-password123' })
    const stored = await kit.db.from('users').where('id', resetUser.id).first()
    assert.equal(resetUser.email, 'person@example.test')
    assert.isTrue(await kit.hash.verify(stored.password, 'new-password123'))
    assert.lengthOf(await kit.db.from('password_reset_tokens'), 0)
    assert.deepEqual(
      recorder.calls.map((call) => call.method),
      ['passwordResetProvision', 'passwordResetCompleted']
    )
  })
})
