import { spawnSync } from 'node:child_process'
import { test } from '@japa/runner'
import { transaction } from '../src/db.ts'
import { resolveConfig as defineConfig } from '../src/config.ts'
import { useTestApp } from './helpers/app.ts'
import { accountKit, makeConfig, makeUsersAdapter } from './helpers/fakes.ts'
import { locksRows } from './helpers/dialect.ts'
import { dbTime } from './helpers/db_time.ts'

test.group('managed transaction wrapper', (group) => {
  const kit = useTestApp(group)

  test('rejects an active global transaction without changing its connection or writes', async ({
    assert,
  }) => {
    const outer = await kit.db.beginGlobalTransaction()
    const native = locksRows ? null : await outer.getWriteClient().client.acquireConnection()
    const timeout = native?.pragma('busy_timeout', { simple: true })
    let callbackCalls = 0
    try {
      await outer.table('users').insert({ email: 'outer@example.test', created_at: dbTime(kit) })
      let failure: Error | undefined
      try {
        await transaction(kit.db, async () => {
          callbackCalls++
        })
      } catch (error) {
        failure = error as Error
      }
      assert.instanceOf(failure, Error)
      assert.equal(callbackCalls, 0)
      assert.isFalse(outer.isCompleted)
      if (native) {
        assert.isTrue(native.inTransaction)
        assert.equal(native.pragma('busy_timeout', { simple: true }), timeout)
      }
      assert.isNotNull(await outer.from('users').where('email', 'outer@example.test').first())
      assert.include(failure!.message, 'requires its own transaction')
      await kit.db.commitGlobalTransaction()
      assert.isNotNull(await kit.db.from('users').where('email', 'outer@example.test').first())
    } finally {
      if (!outer.isCompleted) await kit.db.rollbackGlobalTransaction()
    }
  })

  test('rejects a credential write inside a PostgreSQL global transaction before callbacks or mutation', async ({
    assert,
  }) => {
    if (!locksRows) return
    const users = makeUsersAdapter(kit.db, kit.hash)
    const user = await kit.db.transaction((trx) =>
      users.create(
        {
          email: 'global@example.test',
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
          users,
          onCredentialsChanged: async () => {
            callbacks++
          },
        })
      )
    )
    const outer = await kit.db.beginGlobalTransaction()
    try {
      await outer.from('users').where('id', user.id).update({ email_verified_at: null })
      await assert.rejects(
        () =>
          account.emailPasswordManagement.changePassword({
            actorId: user.id,
            currentPassword: 'originalPassword123',
            newPassword: 'changedPassword123',
          }),
        /requires its own transaction/
      )
      assert.equal(callbacks, 0)
      const innerRow = await outer.from('users').where('id', user.id).first()
      const externalRow = await observer('users').where('id', user.id).first()
      assert.equal(innerRow.password, before.password)
      assert.equal(externalRow.password, before.password)
      await kit.db.rollbackGlobalTransaction()
      assert.deepEqual(await observer('users').where('id', user.id).first(), before)
    } finally {
      if (!outer.isCompleted) await kit.db.rollbackGlobalTransaction()
    }
  })

  test('propagates a non-busy error once and rolls back', async ({ assert }) => {
    let attempts = 0
    try {
      await transaction(kit.db, async (trx) => {
        attempts++
        await trx.table('users').insert({ email: 'error@example.test', created_at: dbTime(kit) })
        throw new Error('terminal')
      })
      assert.fail('expected rejection')
    } catch (error) {
      assert.equal((error as Error).message, 'terminal')
    }
    assert.equal(attempts, 1)
    assert.isNull(await kit.db.from('users').where('email', 'error@example.test').first())
  })
})

test.group('application transaction commit hooks', () => {
  test('a failing hook is named in the debug line without its message and siblings still run', async ({
    assert,
  }) => {
    const secret = 'Diana Prince private note'
    // debuglog reads NODE_DEBUG once at load, so the engine runs in a child process.
    const program = `
      import assert from 'node:assert/strict'
      import { afterTransactionCommit } from './src/transaction.ts'

      class HookFailure extends Error {}
      const hooks = []
      const trx = {
        after: (_event, hook) => hooks.push(hook),
        getWriteClient: () => ({ executionPromise: Promise.resolve() }),
      }
      const ran = []
      afterTransactionCommit(trx, async () => {
        ran.push('coded')
        throw Object.assign(new Error('${secret}'), { code: 'E_HOOK_FAILED' })
      })
      afterTransactionCommit(trx, async () => {
        ran.push('classed')
        throw new HookFailure('${secret}')
      })
      afterTransactionCommit(trx, async () => {
        ran.push('sibling')
      })
      for (const hook of hooks) await hook()
      assert.deepEqual(ran, ['coded', 'classed', 'sibling'])
    `
    const child = spawnSync(
      process.execPath,
      ['--import=@poppinss/ts-exec', '--input-type=module', '--eval', program],
      {
        cwd: new URL('../', import.meta.url),
        env: { ...process.env, NODE_DEBUG: 'account-kit:transaction' },
        encoding: 'utf8',
        timeout: 30_000,
      }
    )
    assert.equal(child.status, 0, child.stderr)
    assert.include(
      child.stderr,
      'Account change committed but an application transaction hook failed: E_HOOK_FAILED'
    )
    assert.include(
      child.stderr,
      'Account change committed but an application transaction hook failed: HookFailure'
    )
    assert.notInclude(child.stderr, secret)
  })
})
