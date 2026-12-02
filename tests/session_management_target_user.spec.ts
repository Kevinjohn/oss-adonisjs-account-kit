import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import {
  E_ACCOUNT_KIT_INVALID_SESSION,
  E_ACCOUNT_KIT_POST_COMMIT,
  E_ACCOUNT_KIT_USER_NOT_FOUND,
} from '../src/errors.ts'
import { TransactionManager } from '../src/transaction_manager.ts'
import type { AccountKitConfig, CurrentAccountInput, UserId } from '../src/types.ts'
import { accessTokenDefaults } from './helpers/access_tokens.ts'
import { useTestApp } from './helpers/app.ts'
import { dbTime } from './helpers/db_time.ts'
import { testEngine } from './helpers/dialect.ts'
import { insertUser, makeService } from './helpers/fakes.ts'

for (const strategy of ['session', 'access_tokens'] as const) {
  test.group(`admin session revocation with ${strategy}`, (group) => {
    const kit = useTestApp(group)
    const guard = strategy === 'session' ? 'web' : 'api'
    const table = strategy === 'session' ? 'account_sessions' : 'auth_access_tokens'
    const owner = strategy === 'session' ? 'user_id' : 'tokenable_id'
    const service = (overrides: Partial<AccountKitConfig> = {}) =>
      makeService(kit, {
        enabled: ['sessionManagement'],
        authentication: { strategy, guard },
        minRequestMs: 0,
        ...overrides,
      }).account

    async function signIn(
      account: ReturnType<typeof service>,
      userId: UserId,
      email: string,
      label: string
    ): Promise<CurrentAccountInput> {
      if (strategy === 'access_tokens') {
        const [row] = await kit.db
          .table(table)
          .insert({
            tokenable_id: userId,
            ...accessTokenDefaults,
            name: label,
            hash: `hash-${label}`,
            created_at: dbTime(kit, DateTime.utc()),
          })
          .returning('id')
        return { userId, tokenId: typeof row === 'object' ? row.id : row }
      }

      let current: CurrentAccountInput | undefined
      await account.authentication.login(
        { email, password: 'password123', clientKey: 'client', sessionLabel: label },
        {
          strategy: 'session',
          name: guard,
          establish: async (id, revision, sessionHandle) => {
            current = { userId: id, revision, sessionHandle }
          },
          terminate: async () => {},
        }
      )
      return current!
    }

    for (const numberOfSignIns of [1, 2]) {
      test(`revokes ${numberOfSignIns} sign-in(s) and leaves the other account signed in`, async ({
        assert,
      }) => {
        const user = await insertUser(kit)
        const other = await insertUser(kit, { email: 'other@example.test' })
        const account = service()
        const target = []
        for (let index = 0; index < numberOfSignIns; index++)
          target.push(await signIn(account, user.id, user.email, `Target ${index}`))
        const unaffected = await signIn(account, other.id, other.email, 'Other')
        const sessions = account.authentication.sessions

        assert.deepEqual(await sessions.revokeAllForUser({ userId: user.id }), {
          revokedCount: numberOfSignIns,
        })
        for (const current of target)
          await assert.rejects(
            () => account.authentication.current(current),
            E_ACCOUNT_KIT_INVALID_SESSION
          )
        await account.authentication.current(unaffected)
        assert.deepEqual(await sessions.revokeAllForUser({ userId: user.id }), { revokedCount: 0 })
        assert.lengthOf(await kit.db.from(table).where(owner, user.id), 0)
      })
    }

    test('clears only the target’s pending sign-in state and reports the active table count', async ({
      assert,
    }) => {
      const user = await insertUser(kit, { email: 'bruce.wayne@example.test' })
      const other = await insertUser(kit, { email: 'clark.kent@example.test' })
      const account = service()
      await signIn(account, user.id, user.email, 'Batcave')
      const unaffected = await signIn(account, other.id, other.email, 'Fortress')
      const now = DateTime.utc()
      const timestamps = {
        created_at: dbTime(kit, now),
        expires_at: dbTime(kit, now.plus({ hours: 1 })),
      }
      const pending = [
        ['login_link_tokens', 'tokenable_id'],
        ['social_sensitive_proofs', 'user_id'],
        ['social_transactions', 'user_id'],
        ['account_sessions', 'user_id'],
      ] as const
      for (const [index, fixture] of [user, other].entries()) {
        const challenge = 'c'.repeat(43)
        const hash = String(index + 1).repeat(64)
        await kit.db.table('login_link_tokens').insert({
          tokenable_id: fixture.id,
          email: fixture.email,
          hash,
          client_challenge: challenge,
          ...timestamps,
        })
        await kit.db.table('social_sensitive_proofs').insert({
          user_id: fixture.id,
          purpose: 'password_change',
          hash,
          ...timestamps,
        })
        await kit.db.table('social_transactions').insert({
          user_id: fixture.id,
          provider: 'google',
          intent: 'reauth',
          purpose: 'password_change',
          hash,
          client_challenge: challenge,
          ...timestamps,
        })
        if (strategy === 'access_tokens')
          await kit.db.table('account_sessions').insert({
            user_id: fixture.id,
            handle_hash: hash,
            last_seen_at: timestamps.created_at,
            ...timestamps,
          })
      }

      const revoke = account.authentication.sessions.revokeAllForUser
      const callerRollback = new Error('caller rolled back')
      const transactions = new TransactionManager(kit.db)
      const error = await transactions
        .run(async (trx) => {
          assert.deepEqual(await revoke({ userId: user.id, trx }), { revokedCount: 1 })
          for (const [pendingTable, column] of pending)
            assert.lengthOf(await trx.from(pendingTable).where(column, user.id), 0, pendingTable)
          throw callerRollback
        })
        .catch((cause: unknown) => cause)
      assert.strictEqual(error, callerRollback)
      for (const [pendingTable, column] of pending)
        assert.lengthOf(await kit.db.from(pendingTable).where(column, user.id), 1, pendingTable)

      assert.deepEqual(await revoke({ userId: user.id }), { revokedCount: 1 })
      for (const [pendingTable, column] of pending) {
        assert.lengthOf(await kit.db.from(pendingTable).where(column, user.id), 0, pendingTable)
        assert.lengthOf(await kit.db.from(pendingTable).where(column, other.id), 1, pendingTable)
      }
      await account.authentication.current(unaffected)
    })

    test('refuses a missing target without publishing an event', async ({ assert }) => {
      const lifecycle: string[] = []
      const account = service({
        onLifecycleNotification: async ({ type }) => void lifecycle.push(type),
      })
      await assert.rejects(
        () => account.authentication.sessions.revokeAllForUser({ userId: 99999 }),
        E_ACCOUNT_KIT_USER_NOT_FOUND
      )
      assert.deepEqual(lifecycle, [])
    })

    test('honours caller rollback and publishes observers in order after commit', async ({
      assert,
    }) => {
      const user = await insertUser(kit)
      const seen: Array<{ type: string; userId: UserId; operationId: string }> = []
      const account = service({
        onCredentialsChanged: async (_user, { operation, userId, operationId }) => {
          assert.lengthOf(await kit.db.from(table).where(owner, userId), 0)
          const snapshot = await account.authentication.inspectAccountAccess({
            userId,
            requireActive: false,
          })
          assert.isNotNull(snapshot.revision)
          seen.push({ type: operation, userId, operationId })
        },
        onLifecycleNotification: async (event) => {
          if (event.type === 'sessions.revoked_all') seen.push(event)
        },
      })
      const current = await signIn(account, user.id, user.email, 'Target')
      const revoke = account.authentication.sessions.revokeAllForUser
      const transactions = new TransactionManager(kit.db)
      const rollback = new Error('caller rolled back')

      const rollbackResult = await transactions
        .run(async (trx) => {
          assert.deepEqual(await revoke({ userId: user.id, trx }), { revokedCount: 1 })
          assert.lengthOf(await trx.from(table).where(owner, user.id), 0)
          assert.deepEqual(seen, [])
          throw rollback
        })
        .catch((error: unknown) => error)
      assert.strictEqual(rollbackResult, rollback)
      assert.deepEqual(seen, [])
      await account.authentication.current(current)
      const restored = await kit.db.from('users').where('id', user.id).first()
      assert.isNull(restored.credentials_changed_at)

      await transactions.run(async (trx) => {
        assert.deepEqual(await revoke({ userId: user.id, trx }), { revokedCount: 1 })
        assert.deepEqual(seen, [])
      })
      assert.deepEqual(
        seen.map(({ type, userId }) => [type, userId]),
        [
          ['sign_out_everywhere', user.id],
          ['sessions.revoked_all', user.id],
        ]
      )
      assert.equal(seen[0].operationId, seen[1].operationId)
      await assert.rejects(
        () => account.authentication.current(current),
        E_ACCOUNT_KIT_INVALID_SESSION
      )
    })

    test('a managed caller sees post-commit observer failures without losing other observers', async ({
      assert,
    }) => {
      const user = await insertUser(kit)
      const events: string[] = []
      const account = service({
        onLifecycleNotification: async ({ type }) => {
          events.push(type)
          if (events.length === 1) throw new Error('observer failed')
        },
      })
      const current = await signIn(account, user.id, user.email, 'Target')
      const transactions = new TransactionManager(kit.db)
      await assert.rejects(
        () =>
          transactions.run(async (trx) => {
            const revoke = account.authentication.sessions.revokeAllForUser
            assert.deepEqual(await revoke({ userId: user.id, trx }), { revokedCount: 1 })
            assert.deepEqual(await revoke({ userId: user.id, trx }), { revokedCount: 0 })
            assert.deepEqual(events, [])
          }),
        E_ACCOUNT_KIT_POST_COMMIT
      )
      assert.deepEqual(events, ['sessions.revoked_all', 'sessions.revoked_all'])
      await assert.rejects(
        () => account.authentication.current(current),
        E_ACCOUNT_KIT_INVALID_SESSION
      )
    })

    test('a native PostgreSQL transaction publishes only after a confirmed commit', async ({
      assert,
    }) => {
      const user = await insertUser(kit)
      const events: string[] = []
      const account = service({
        onLifecycleNotification: async ({ type }) => void events.push(type),
      })
      const current = await signIn(account, user.id, user.email, 'Target')
      const revoke = account.authentication.sessions.revokeAllForUser

      await kit.db
        .rawQuery(
          'CREATE TABLE test_revocation_commit (user_id integer REFERENCES users(id) DEFERRABLE INITIALLY DEFERRED)'
        )
        .exec()
      try {
        const failed = await kit.db.transaction()
        const completion = failed.getWriteClient().executionPromise.catch((error: unknown) => error)
        await revoke({ userId: user.id, trx: failed })
        await failed.table('test_revocation_commit').insert({ user_id: -1 })
        await failed.commit().catch((error: unknown) => error)
        assert.propertyVal(await completion, 'code', '23503')
        assert.deepEqual(events, [])
        await account.authentication.current(current)

        await kit.db.transaction(async (trx) => {
          await assert.rejects(
            () => trx.transaction((savepoint) => revoke({ userId: user.id, trx: savepoint })),
            'Account Kit session revocation requires a top-level transaction'
          )
          assert.lengthOf(await trx.from(table).where(owner, user.id), 1)
          assert.deepEqual(await revoke({ userId: user.id, trx }), { revokedCount: 1 })
          assert.deepEqual(events, [])
        })
        assert.deepEqual(events, ['sessions.revoked_all'])
      } finally {
        await kit.db.connection().schema.dropTableIfExists('test_revocation_commit')
      }
    }).skip(testEngine !== 'pg', 'PostgreSQL only')

    test('a native PostgreSQL observer failure leaves subsequent commit callbacks intact', async ({
      assert,
    }) => {
      const first = await insertUser(kit)
      const second = await insertUser(kit, { email: 'second@example.test' })
      const seen: UserId[] = []
      const account = service({
        onLifecycleNotification: async (event) => {
          if (event.type !== 'sessions.revoked_all') return
          seen.push(event.userId)
          if (event.userId === first.id) throw new Error('observer failed')
        },
      })
      const firstCurrent = await signIn(account, first.id, first.email, 'First')
      const secondCurrent = await signIn(account, second.id, second.email, 'Second')
      const revoke = account.authentication.sessions.revokeAllForUser
      let applicationObservedCommit = false

      await kit.db.transaction(async (trx) => {
        assert.deepEqual(await revoke({ userId: first.id, trx }), { revokedCount: 1 })
        assert.deepEqual(await revoke({ userId: second.id, trx }), { revokedCount: 1 })
        trx.after('commit', () => {
          applicationObservedCommit = true
        })
        assert.deepEqual(seen, [])
      })

      assert.deepEqual(seen, [first.id, second.id])
      assert.isTrue(applicationObservedCommit)
      for (const current of [firstCurrent, secondCurrent])
        await assert.rejects(
          () => account.authentication.current(current),
          E_ACCOUNT_KIT_INVALID_SESSION
        )
    }).skip(testEngine !== 'pg', 'PostgreSQL only')

    test('requires the SQLite writer lock for caller-owned transactions', async ({ assert }) => {
      const user = await insertUser(kit)
      const account = service()
      const current = await signIn(account, user.id, user.email, 'Target')
      await kit.db.transaction(async (trx) => {
        await assert.rejects(
          () => account.authentication.sessions.revokeAllForUser({ userId: user.id, trx }),
          /requires a transaction from TransactionManager.run/
        )
      })
      await account.authentication.current(current)
    }).skip(testEngine !== 'sqlite', 'SQLite only')

    test('runs the credential transaction hook after deletion and rolls back on failure', async ({
      assert,
    }) => {
      const user = await insertUser(kit)
      const failure = new Error('transaction hook failed')
      const lifecycle: string[] = []
      const account = service({
        onCredentialsChangedTransaction: async (_user, context, trx) => {
          assert.equal(context.operation, 'sign_out_everywhere')
          assert.lengthOf(await trx.from(table).where(owner, user.id), 0)
          const changed = await trx.from('users').where('id', user.id).first()
          assert.isNotNull(changed.credentials_changed_at)
          throw failure
        },
        onLifecycleNotification: async ({ type }) => void lifecycle.push(type),
      })
      const current = await signIn(account, user.id, user.email, 'Target')
      const result = await account.authentication.sessions
        .revokeAllForUser({ userId: user.id })
        .catch((error: unknown) => error)
      assert.strictEqual(result, failure)
      await account.authentication.current(current)
      const restored = await kit.db.from('users').where('id', user.id).first()
      assert.isNull(restored.credentials_changed_at)
      assert.deepEqual(lifecycle, [])
    })

    test('reports an observer failure after revocation and still publishes the lifecycle event', async ({
      assert,
    }) => {
      const user = await insertUser(kit)
      const lifecycle: string[] = []
      const account = service({
        onCredentialsChanged: async () => {
          throw new Error('observer failed')
        },
        onLifecycleNotification: async ({ type }) => void lifecycle.push(type),
      })
      const current = await signIn(account, user.id, user.email, 'Target')
      await assert.rejects(
        () => account.authentication.sessions.revokeAllForUser({ userId: user.id }),
        E_ACCOUNT_KIT_POST_COMMIT
      )
      assert.deepEqual(lifecycle, ['sessions.revoked_all'])
      await assert.rejects(
        () => account.authentication.current(current),
        E_ACCOUNT_KIT_INVALID_SESSION
      )
    })
  })
}
