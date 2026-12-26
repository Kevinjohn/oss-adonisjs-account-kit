import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import {
  E_ACCOUNT_KIT_CAPABILITY_DISABLED,
  E_ACCOUNT_KIT_INVALID_CONFIGURATION,
  E_ACCOUNT_KIT_INVALID_INPUT,
} from '../src/errors.ts'
import { readIsoTimestamp, sqlTimestamp, TransactionManager } from '../src/transaction/main.ts'
import type { UsersAdapter } from '../src/types.ts'
import { useTestApp } from './helpers/app.ts'
import { locksRows } from './helpers/dialect.ts'
import { insertUser, makeService, tokenFrom } from './helpers/fakes.ts'

test.group('Account Kit extension seam', (group) => {
  const fixture = useTestApp(group)

  test('user lookups read the caller transaction through the configured adapter', async ({
    assert,
  }) => {
    const user = await insertUser(fixture)
    const { account } = makeService(fixture)
    const transactions = new TransactionManager(fixture.db)
    const at = DateTime.fromISO('2026-11-28T12:34:56.000Z')
    const changedEmail = 'changed@example.test'

    await transactions.run(async (trx) => {
      await account.users.lock(trx, user.id)
      await trx
        .from('users')
        .where('id', user.id)
        .update({
          email: changedEmail,
          email_verified_at: sqlTimestamp(trx, at),
        })
      const byId = await account.users.findById(user.id, trx)
      const byEmail = await account.users.findByEmail(changedEmail, trx)
      assert.equal(byId?.email, changedEmail)
      assert.equal(byEmail?.id, user.id)
      assert.isNull(await account.users.findByEmail(user.email, trx))
      const stored = await trx.from('users').where('id', user.id).firstOrFail()
      assert.equal(readIsoTimestamp(stored.email_verified_at), at.toUTC().toISO())
    })

    const committed = await account.users.findById(user.id)
    assert.equal(committed?.email, changedEmail)
    assert.isNull(await account.users.findByEmail(user.email))
  })

  test('guard assertion rejects the wrong name, strategy and absent configuration', ({
    assert,
  }) => {
    const { account } = makeService(fixture, {
      authentication: { strategy: 'session', guard: 'web' },
    })
    assert.doesNotThrow(() =>
      account.authentication.assertGuard({ name: 'web', strategy: 'session' })
    )
    assert.throws(
      () => account.authentication.assertGuard({ name: 'api', strategy: 'session' }),
      /expected web session guard/
    )
    assert.throws(
      () => account.authentication.assertGuard({ name: 'web', strategy: 'access_tokens' }),
      /expected web session guard/
    )
    assert.throws(
      () =>
        makeService(fixture).account.authentication.assertGuard({
          name: 'web',
          strategy: 'session',
        }),
      E_ACCOUNT_KIT_CAPABILITY_DISABLED
    )
  })

  test('user lookups report the missing method on an otherwise valid minimal configuration', async ({
    assert,
  }) => {
    const { account } = makeService(fixture, { enabled: [], users: {} as UsersAdapter })
    for (const [field, lookup] of [
      ['users.findById', () => account.users.findById(1)],
      ['users.findByEmail', () => account.users.findByEmail('sam@example.test')],
    ] as const) {
      const failure = await Promise.resolve()
        .then(lookup)
        .catch((error: unknown) => error)
      assert.instanceOf(failure, E_ACCOUNT_KIT_INVALID_CONFIGURATION)
      assert.propertyVal(failure, 'field', field)
    }
  })

  test('user locking on SQLite requires the transaction that owns the writer lock', async ({
    assert,
  }) => {
    const user = await insertUser(fixture)
    const { account } = makeService(fixture)
    await fixture.db.transaction(async (trx) => {
      await assert.rejects(
        () => account.users.lock(trx, user.id),
        /locking on SQLite requires a transaction from TransactionManager.run/
      )
    })
    await new TransactionManager(fixture.db).run((trx) => account.users.lock(trx, user.id))
  }).skip(locksRows, 'PostgreSQL and MySQL lock the row in the supplied transaction')

  test('a scoped invitation cannot run the unscoped replacement hook', async ({ assert }) => {
    const { account, recorder } = makeService(fixture)
    const input = { email: 'new@example.test', role: 'member', deliver: 'print' } as const
    const unscoped = await account.operator.invite(input)
    const scoped = await account.operator.invite({ ...input, scope: 'team-a' })
    let hookCalls = 0
    await assert.rejects(
      () =>
        account.operator.invite({
          ...input,
          scope: 'team-a',
          onIssuedTransaction: async () => {
            hookCalls++
          },
        }),
      E_ACCOUNT_KIT_INVALID_INPUT,
      'onIssuedTransaction requires an unscoped invitation'
    )
    assert.equal(hookCalls, 0)
    assert.lengthOf(recorder.calls, 0)
    for (const { url, invitation } of [unscoped, scoped])
      assert.deepEqual(await account.invitations.inspect({ token: tokenFrom(url) }), {
        email: input.email,
        role: input.role,
        scope: invitation.scope,
      })
  })

  test('the invitation hook rolls back its write and the replacement together', async ({
    assert,
  }) => {
    const user = await insertUser(fixture)
    const nextEmail = 'changed@example.test'
    const observerEmails: Array<string | null | undefined> = []
    const { account } = makeService(fixture, {
      onLifecycleNotification: async (event) => {
        if (event.type === 'invitation.sent') {
          const row = await fixture.db.from('users').where('id', user.id).first()
          observerEmails.push(row?.unverified_email)
        }
      },
    })
    const input = { email: 'new@example.test', role: 'member', deliver: 'print' } as const
    const previous = await account.operator.invite(input)
    const hookFailure = new Error('companion write failed')
    const writeCompanionState: NonNullable<
      Parameters<typeof account.operator.invite>[0]['onIssuedTransaction']
    > = async (invitation, trx) => {
      const row = await trx.from('account_invitations').where('email', input.email).first()
      assert.equal(row?.id, invitation.id)
      await trx.from('users').where('id', user.id).update({ unverified_email: nextEmail })
    }

    let failure: unknown
    try {
      await account.operator.invite({
        ...input,
        onIssuedTransaction: async (invitation, trx) => {
          await writeCompanionState(invitation, trx)
          throw hookFailure
        },
      })
    } catch (error) {
      failure = error
    }
    assert.strictEqual(failure, hookFailure)
    assert.deepEqual(await account.invitations.inspect({ token: tokenFrom(previous.url) }), {
      email: input.email,
      role: input.role,
      scope: null,
    })
    const unchanged = await account.users.findById(user.id)
    assert.isNull(unchanged?.unverifiedEmail)
    assert.deepEqual(observerEmails, [null])

    const replacement = await account.operator.invite({
      ...input,
      scope: null,
      onIssuedTransaction: writeCompanionState,
    })
    assert.notEqual(replacement.invitation.id, previous.invitation.id)
    assert.isNull(await account.invitations.inspect({ token: tokenFrom(previous.url) }))
    assert.deepEqual(observerEmails, [null, nextEmail])
  })
})
