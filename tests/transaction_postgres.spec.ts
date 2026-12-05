import { test } from '@japa/runner'
import { transaction } from '../src/db.ts'
import { resolveConfig as defineConfig } from '../src/config.ts'
import { E_ACCOUNT_KIT_POST_COMMIT } from '../src/errors.ts'
import { TransactionManager } from '../src/transaction/main.ts'
import { DateTime } from 'luxon'
import { useTestApp } from './helpers/app.ts'
import { accountKit, makeConfig, makeService, makeUsersAdapter } from './helpers/fakes.ts'
import { testEngine } from './helpers/dialect.ts'
import { dbTime } from './helpers/db_time.ts'

test.group('managed transaction wrapper', (group) => {
  const kit = useTestApp(group)

  test('rejects a PostgreSQL deferred-constraint COMMIT without commit events or durable writes', async ({
    assert,
  }) => {
    await kit.db
      .rawQuery(
        'CREATE TABLE test_deferred_commit (id integer PRIMARY KEY, user_id integer REFERENCES users(id) DEFERRABLE INITIALLY DEFERRED)'
      )
      .exec()
    let commits = 0
    let rollbacks = 0
    let commitHooksRun = 0
    let afterRollbacks = 0
    try {
      let failure: unknown
      try {
        await transaction(kit.db, async (trx) => {
          trx.on('commit', () => {
            commits++
          })
          trx.on('rollback', () => {
            rollbacks++
          })
          trx.after('commit', () => {
            commitHooksRun++
          })
          trx.after('rollback', () => {
            afterRollbacks++
          })
          await trx.table('test_deferred_commit').insert({ id: 1, user_id: -1 })
          return 'claimed committed'
        })
      } catch (error) {
        failure = error
      }
      assert.equal((failure as { code?: string })?.code, '23503')
      assert.equal(commits, 0)
      assert.equal(commitHooksRun, 0)
      assert.equal(rollbacks, 1)
      assert.equal(afterRollbacks, 1)
      assert.lengthOf(await kit.db.from('test_deferred_commit'), 0)

      await transaction(kit.db, async (trx) => {
        await trx
          .table('users')
          .insert({ email: 'reused@example.test', created_at: dbTime(kit, DateTime.utc()) })
      })
      assert.isNotNull(await kit.db.from('users').where('email', 'reused@example.test').first())
    } finally {
      await kit.db.connection().schema.dropTableIfExists('test_deferred_commit')
    }
  }).skip(testEngine !== 'pg', 'PostgreSQL only')

  test('a PostgreSQL commit failure rejects password change and suppresses its post-commit callback', async ({
    assert,
  }) => {
    await kit.db
      .rawQuery(
        'CREATE TABLE test_deferred_commit (id integer PRIMARY KEY, user_id integer REFERENCES users(id) DEFERRABLE INITIALLY DEFERRED)'
      )
      .exec()
    try {
      const users = makeUsersAdapter(kit.db, kit.hash)
      const user = await kit.db.transaction((trx) =>
        users.create(
          {
            email: 'deferred@example.test',
            password: 'originalPassword123',
            unverifiedEmail: null,
          },
          trx
        )
      )
      const observer = kit.db.connection().getWriteClient()
      const before = await observer('users').where('id', user.id).first()
      let callbacks = 0
      const account = accountKit(
        kit,
        defineConfig(
          makeConfig({
            users: {
              ...users,
              async setPassword(...args) {
                await users.setPassword(...args)
                await args[2].table('test_deferred_commit').insert({ id: 1, user_id: -1 })
              },
            },
            onCredentialsChanged: async () => {
              callbacks++
            },
          })
        )
      )
      let failure: unknown
      try {
        await account.emailPasswordManagement.changePassword({
          actorId: user.id,
          currentPassword: 'originalPassword123',
          newPassword: 'changedPassword123',
        })
      } catch (error) {
        failure = error
      }
      assert.equal((failure as { code?: string })?.code, '23503')
      assert.equal(callbacks, 0)
      assert.deepEqual(await observer('users').where('id', user.id).first(), before)
      assert.lengthOf(await observer('test_deferred_commit'), 0)
    } finally {
      await kit.db.connection().schema.dropTableIfExists('test_deferred_commit')
    }
  }).skip(testEngine !== 'pg', 'PostgreSQL only')

  test('runs trx.after commit hooks outside the nesting scope and surfaces failures', async ({
    assert,
  }) => {
    const transactions = new TransactionManager(kit.db)
    const { account, recorder, users } = makeService(kit)

    let commitHookRuns = 0
    const userId = await transactions.run(async (trx) => {
      const user = await users.create(
        { email: 'pg-hook-commit@example.test', password: null, unverifiedEmail: null },
        trx
      )
      trx.after('commit', async () => {
        commitHookRuns++
        await account.emailVerification.send({ userId: user.id })
      })
      return user.id
    })

    assert.equal(commitHookRuns, 1)
    assert.lengthOf(recorder.calls, 1)
    const proof = await kit.db
      .from('email_verification_tokens')
      .where('tokenable_id', userId)
      .first()
    assert.isNotNull(proof)
    assert.equal(proof.email, 'pg-hook-commit@example.test')

    let rollbackCommitHooks = 0
    await assert.rejects(
      () =>
        transactions.run(async (trx) => {
          trx.after('commit', () => {
            rollbackCommitHooks++
          })
          throw new Error('rollback work')
        }),
      /rollback work/
    )
    assert.equal(rollbackCommitHooks, 0)

    const hookFailure = new Error('commit hook failed')
    try {
      await transactions.run(async (trx) => {
        await trx
          .table('users')
          .insert({ email: 'pg-hook-failed@example.test', created_at: dbTime(kit, DateTime.utc()) })
        trx.after('commit', () => {
          throw hookFailure
        })
      })
      assert.fail('expected post-commit failure')
    } catch (error) {
      assert.instanceOf(error, E_ACCOUNT_KIT_POST_COMMIT)
      assert.strictEqual(
        (error as InstanceType<typeof E_ACCOUNT_KIT_POST_COMMIT>).cause,
        hookFailure
      )
    }
    assert.isNotNull(
      await kit.db.from('users').where('email', 'pg-hook-failed@example.test').first()
    )

    await transactions.run(async () => {
      await assert.rejects(() => transactions.run(async () => {}), /cannot be nested/)
    })
  }).skip(testEngine !== 'pg', 'PostgreSQL only')
})
