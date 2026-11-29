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
      assert.isNull(
        (await kit.db.from('users').where('id', user.id).first()).credentials_changed_at
      )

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
          assert.isNotNull(
            (await trx.from('users').where('id', user.id).first()).credentials_changed_at
          )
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
      assert.isNull(
        (await kit.db.from('users').where('id', user.id).first()).credentials_changed_at
      )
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
