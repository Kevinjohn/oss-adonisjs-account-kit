import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import { E_ACCOUNT_KIT_INVALID_SESSION } from '../src/errors.ts'
import { TransactionManager } from '../src/transaction/main.ts'
import type { AccountKitConfig, CurrentAccountInput, Trx } from '../src/types.ts'
import { useTestApp } from './helpers/app.ts'
import { dbTime } from './helpers/db_time.ts'
import { locksRows, testEngine } from './helpers/dialect.ts'
import { insertUser, makeService } from './helpers/fakes.ts'
import { createBarrier, waitForDatabaseLockWait } from './helpers/lock_coordination.ts'

test.group('current account in a caller transaction', (group) => {
  const kit = useTestApp(group, { sqlitePoolMax: 1 })
  const service = (overrides: Partial<AccountKitConfig> = {}) =>
    makeService(kit, {
      authentication: { strategy: 'session', guard: 'web' },
      enabled: ['sessionManagement'],
      sessionManagement: { idleExpiry: '30m', absoluteExpiry: '2h' },
      minRequestMs: 0,
      ...overrides,
    }).account

  async function signIn(account: ReturnType<typeof service>, email: string) {
    let current!: CurrentAccountInput
    await account.authentication.login(
      { email, password: 'password123', clientKey: 'fixture' },
      {
        strategy: 'session',
        name: 'web',
        async establish(userId, revision, sessionHandle) {
          current = { userId, revision, sessionHandle }
        },
        async terminate() {},
      }
    )
    return current
  }

  test('uses the raw caller transaction to acquire and reuse the writer lock', async ({
    assert,
  }) => {
    const user = await insertUser(kit, { verified: false })
    await kit.db.from('users').where('id', user.id).update({ unverified_email: null })
    let hostTransaction: Trx | undefined
    const account = service({
      authentication: {
        strategy: 'session',
        guard: 'web',
        async canAccess(_user, trx) {
          if (hostTransaction) assert.strictEqual(trx, hostTransaction)
          return true
        },
      },
    })
    const current = await signIn(account, user.email)
    const email = 'updated@example.test'
    const queries: string[] = []
    await kit.db.transaction(async (trx) => {
      hostTransaction = trx
      trx.getWriteClient().on('query', ({ sql }: { sql: string }) => queries.push(sql))
      const signedIn = await account.authentication.currentInTransaction(current, trx)
      assert.deepEqual(signedIn, {
        id: user.id,
        email: user.email,
        unverifiedEmail: null,
        hasPassword: true,
        active: true,
      })
      const repeated = await account.authentication.currentInTransaction(current, trx)
      assert.deepEqual(repeated, signedIn)
      await trx.from('users').where('id', user.id).update({ email })
    })
    const stored = await kit.db.from('users').where('id', user.id).firstOrFail()
    assert.equal(stored.email, email)
    assert.isFalse(queries.some((sql) => /^savepoint/i.test(sql)))
    assert.lengthOf(
      queries.filter((sql) => sql.includes('update account_transaction_lock')),
      testEngine === 'sqlite' ? 1 : 0
    )
  })

  test('rejects a completed transaction', async ({ assert }) => {
    const user = await insertUser(kit)
    const account = service()
    const current = await signIn(account, user.email)
    const trx = await kit.db.transaction()
    await trx.rollback()
    await assert.rejects(
      () => account.authentication.currentInTransaction(current, trx),
      /requires a live transaction/
    )
  })

  test('uses the lock already held by TransactionManager.run', async ({ assert }) => {
    const user = await insertUser(kit)
    const account = service()
    const current = await signIn(account, user.email)
    const queries: string[] = []
    await new TransactionManager(kit.db).run(async (trx) => {
      trx.getWriteClient().on('query', ({ sql }: { sql: string }) => queries.push(sql))
      await account.users.lock(trx, user.id)
      await account.authentication.currentInTransaction(current, trx)
      await account.authentication.currentInTransaction(current, trx)
    })
    assert.isFalse(queries.some((sql) => sql.includes('update account_transaction_lock')))
  })

  test('rolls back both session activity and the host write on the caller’s failure', async ({
    assert,
  }) => {
    const user = await insertUser(kit)
    const account = service()
    const current = await signIn(account, user.email)
    const sessions = () => kit.db.from('account_sessions').where('user_id', user.id)
    await sessions().update({
      last_seen_at: dbTime(kit, DateTime.utc().minus({ minutes: 6 })),
      expires_at: dbTime(kit, DateTime.utc().plus({ minutes: 10 })),
    })
    const before = await sessions().firstOrFail()
    const failure = new Error('host write failed')
    let caught: unknown
    try {
      await kit.db.transaction(async (trx) => {
        await account.authentication.currentInTransaction(current, trx)
        const inside = await trx.from('account_sessions').where('user_id', user.id).firstOrFail()
        assert.notDeepEqual(inside.last_seen_at, before.last_seen_at)
        assert.notDeepEqual(inside.expires_at, before.expires_at)
        await trx.from('users').where('id', user.id).update({ email: 'discarded@example.test' })
        throw failure
      })
    } catch (error) {
      caught = error
    }
    assert.strictEqual(caught, failure)
    const after = await sessions().firstOrFail()
    const stored = await kit.db.from('users').where('id', user.id).firstOrFail()
    assert.equal(stored.email, user.email)
    assert.deepEqual(after, before)
  })

  test('fails closed without the SQLite writer lock singleton or table', async ({ assert }) => {
    const user = await insertUser(kit)
    const account = service()
    const current = await signIn(account, user.email)
    await kit.db.transaction(async (trx) => {
      await trx.from('account_transaction_lock').where('id', 1).delete()
      await assert.rejects(
        () => account.authentication.currentInTransaction(current, trx),
        /transaction lock row is missing/
      )
      await trx.table('account_transaction_lock').insert({ id: 1, version: 0 })
      const accepted = await account.authentication.currentInTransaction(current, trx)
      assert.equal(accepted.id, user.id)
    })

    const abort = new Error('restore the lock table')
    await assert.rejects(
      () =>
        kit.db.transaction(async (trx) => {
          await trx.schema.dropTable('account_transaction_lock')
          await assert.rejects(
            () => account.authentication.currentInTransaction(current, trx),
            /SQLite transaction lock is missing/
          )
          throw abort
        }),
      /restore the lock table/
    )
  }).skip(testEngine !== 'sqlite', 'SQLite owns the writer lock table')

  test('rejects missing and stale session credentials without committing host writes', async ({
    assert,
  }) => {
    const user = await insertUser(kit)
    const other = await insertUser(kit, { email: 'other@example.test' })
    const account = service()
    const current = await signIn(account, user.email)
    assert.isNull(current.revision)
    for (const invalid of [
      { ...current, userId: 99_999 },
      { ...current, userId: other.id },
      { userId: user.id, sessionHandle: current.sessionHandle },
      { ...current, sessionHandle: undefined },
      { ...current, sessionHandle: 'missing' },
    ]) {
      await assert.rejects(
        () =>
          kit.db.transaction((trx) => account.authentication.currentInTransaction(invalid, trx)),
        E_ACCOUNT_KIT_INVALID_SESSION
      )
    }
    await kit.db
      .from('users')
      .where('id', user.id)
      .update({
        credentials_changed_at: dbTime(kit, DateTime.utc()),
      })
    await assert.rejects(
      () =>
        kit.db.transaction(async (trx) => {
          await trx.from('users').where('id', other.id).update({ email: 'discarded@example.test' })
          await account.authentication.currentInTransaction(current, trx)
        }),
      E_ACCOUNT_KIT_INVALID_SESSION
    )
    const preserved = await kit.db.from('users').where('id', other.id).firstOrFail()
    assert.equal(preserved.email, other.email)
  })

  test('refuses idle and absolute expiry independently', async ({ assert }) => {
    const user = await insertUser(kit)
    const account = service()
    const current = await signIn(account, user.email)
    const now = DateTime.utc()
    const sessions = () => kit.db.from('account_sessions').where('user_id', user.id)
    for (const [created, idleExpiry] of [
      [now, now.minus({ minutes: 1 })],
      [now.minus({ hours: 3 }), now.plus({ minutes: 15 })],
    ]) {
      await sessions().update({
        created_at: dbTime(kit, created),
        expires_at: dbTime(kit, idleExpiry),
      })
      const before = await sessions().firstOrFail()
      await assert.rejects(
        () =>
          kit.db.transaction((trx) => account.authentication.currentInTransaction(current, trx)),
        E_ACCOUNT_KIT_INVALID_SESSION
      )
      const after = await sessions().firstOrFail()
      assert.deepEqual(after, before)
    }
  })

  test('rechecks restrictions for sign-ins without a registry row', async ({ assert }) => {
    const user = await insertUser(kit, { verified: false })
    let allow = true
    const account = service({
      enabled: [],
      authentication: {
        strategy: 'session',
        guard: 'web',
        canAccess: async () => allow,
      },
    })
    const current = await signIn(account, user.email)
    assert.isUndefined(current.sessionHandle)
    const accepted = await kit.db.transaction((trx) =>
      account.authentication.currentInTransaction(current, trx)
    )
    assert.isFalse(accepted.active)
    allow = false
    await assert.rejects(
      () => kit.db.transaction((trx) => account.authentication.currentInTransaction(current, trx)),
      E_ACCOUNT_KIT_INVALID_SESSION
    )
  })

  test('holds the registry row until the caller commits, then refuses the deleted sign-in', async ({
    assert,
  }) => {
    const user = await insertUser(kit)
    const account = service()
    const current = await signIn(account, user.email)
    const entered = createBarrier('credential verified')
    const finish = createBarrier('complete caller transaction')
    const caller = await kit.db.transaction()
    let revoker: Trx | undefined
    let deletion: Promise<unknown> | undefined
    const verification = (async () => {
      await account.authentication.currentInTransaction(current, caller)
      entered.signal()
      await finish.promise
    })()
    entered.observe(verification)

    async function backendId(trx: Trx) {
      const result = await trx
        .rawQuery(
          testEngine === 'pg' ? 'select pg_backend_pid() as id' : 'select connection_id() as id'
        )
        .exec()
      return String((testEngine === 'pg' ? result.rows[0] : result[0][0]).id)
    }

    try {
      await entered.promise
      revoker = await kit.db.transaction()
      const [verifierId, revokerId] = await Promise.all([backendId(caller), backendId(revoker)])
      // A raw registry delete never takes the account lock. The fresh session does not get touched.
      deletion = revoker.from('account_sessions').where('user_id', user.id).delete().exec()
      void deletion.catch(() => {})
      await waitForDatabaseLockWait(kit, assert, revokerId, verifierId, 'account_sessions')
      finish.signal()
      await verification
      await caller.commit()
      await deletion
      await revoker.commit()
    } finally {
      finish.signal()
      await verification.catch(() => {})
      if (!caller.isCompleted) await caller.rollback()
      await deletion?.catch(() => {})
      if (revoker && !revoker.isCompleted) await revoker.rollback()
    }

    await assert.rejects(
      () => kit.db.transaction((trx) => account.authentication.currentInTransaction(current, trx)),
      E_ACCOUNT_KIT_INVALID_SESSION
    )
  })
    .skip(!locksRows, 'SQLite serialises writers instead of taking credential row locks')
    .timeout(10_000)

  test('refuses a session whose handle changes between verification and the row lock', async ({
    assert,
  }) => {
    const user = await insertUser(kit)
    let changeHandle = false
    const account = service({
      authentication: {
        strategy: 'session',
        guard: 'web',
        async canAccess() {
          if (changeHandle) {
            await kit.db.from('account_sessions').where('user_id', user.id).update({
              handle_hash: 'replaced-by-another-connection',
            })
          }
          return true
        },
      },
    })
    const current = await signIn(account, user.email)
    changeHandle = true
    await assert.rejects(
      () => kit.db.transaction((trx) => account.authentication.currentInTransaction(current, trx)),
      E_ACCOUNT_KIT_INVALID_SESSION
    )
  }).skip(!locksRows, 'SQLite has no independent credential row lock')

  test('accepts a token from the configured table and type and refuses stale or other tokens', async ({
    assert,
  }) => {
    const user = await insertUser(kit)
    const other = await insertUser(kit, { email: 'other@example.test' })
    const table = 'current_api_tokens'
    const schema = kit.db.connection().schema
    await schema.dropTableIfExists(table)
    await schema.createTable(table, (tokens) => {
      tokens.increments('id')
      tokens.integer('tokenable_id').unsigned().notNullable()
      tokens.string('type').notNullable()
    })
    try {
      const account = service({
        authentication: {
          strategy: 'access_tokens',
          guard: 'api',
          tokenTable: table,
          tokenType: 'member',
        },
      })
      await kit.db.table(table).insert([
        { id: 101, tokenable_id: user.id, type: 'member' },
        { id: 102, tokenable_id: user.id, type: 'organisation' },
        { id: 103, tokenable_id: other.id, type: 'member' },
      ])
      const current = { userId: user.id, tokenId: 101 }
      const accepted = await kit.db.transaction((trx) =>
        account.authentication.currentInTransaction(current, trx)
      )
      assert.equal(accepted.id, user.id)
      await kit.db.from(table).where('id', current.tokenId).delete()
      for (const tokenId of [101, 102, 103, undefined]) {
        await assert.rejects(
          () =>
            kit.db.transaction((trx) =>
              account.authentication.currentInTransaction({ userId: user.id, tokenId }, trx)
            ),
          E_ACCOUNT_KIT_INVALID_SESSION
        )
      }
    } finally {
      await schema.dropTableIfExists(table)
    }
  })
})
