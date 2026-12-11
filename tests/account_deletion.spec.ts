import { test } from '@japa/runner'
import { createLucidAdapter } from '../src/adapters/lucid.ts'
import SoftDeletingUser from './helpers/soft_deleting_user.ts'
import { resolveConfig as defineConfig } from '../src/config.ts'
import {
  E_ACCOUNT_KIT_CAPABILITY_DISABLED,
  E_ACCOUNT_KIT_DELIVERY,
  E_ACCOUNT_KIT_IDENTITY_NOT_CONFIRMED,
  E_ACCOUNT_KIT_POST_COMMIT,
  E_ACCOUNT_KIT_SOCIAL_PROOF_INVALID,
  E_ACCOUNT_KIT_THROTTLED,
} from '../src/errors.ts'
import type { AccountKitConfig, AccountUser, LifecycleNotification, Trx } from '../src/types.ts'
import { accessTokenDefaults } from './helpers/access_tokens.ts'
import { useTestApp } from './helpers/app.ts'
import {
  accountKit,
  insertUser,
  makeConfig,
  makeService,
  makeUsersAdapter,
} from './helpers/fakes.ts'
import {
  issueRecentProof,
  seedAccountRows,
  soon,
  userRowCounts,
  userTables,
} from './helpers/account_rows.ts'
import { resetSchema } from './helpers/schema.ts'
import { provider } from './helpers/social_identity.ts'

const none = Object.fromEntries(userTables.map(([table]) => [table, 0]))

test.group('account deletion', (group) => {
  const kit = useTestApp(group)
  const events: LifecycleNotification[] = []
  group.each.setup(() => {
    events.length = 0
  })
  const service = (overrides: Partial<AccountKitConfig> = {}) =>
    makeService(kit, {
      enabled: ['accountDeletion', 'invitations'],
      authentication: { strategy: 'access_tokens', guard: 'api' },
      onLifecycleNotification: async (event) => void events.push(event),
      ...overrides,
    })
  const remove = (account: ReturnType<typeof service>['account'], actorId: AccountUser['id']) =>
    account.accountData.delete({ actorId, currentPassword: 'password123' })

  test('deletes every package row explicitly before the user row', async ({ assert }) => {
    const user = await insertUser(kit)
    const other = await insertUser(kit, { email: 'other@example.test' })
    await seedAccountRows(kit, user.id, 'a')
    await seedAccountRows(kit, other.id, 'b')
    const users = makeUsersAdapter(kit.db, kit.hash)
    const before: Array<Record<string, number>> = []
    const { account, recorder } = service({
      users: {
        ...users,
        async delete(id, trx) {
          // Foreign-key cascades would hide a missing explicit delete; check before the row goes.
          before.push(await userRowCounts(trx, id))
          await users.delete!(id, trx)
        },
      },
    })
    await remove(account, user.id)
    assert.deepEqual(before, [none])
    assert.isNull(await kit.db.from('users').where('id', user.id).first())
    assert.deepEqual(await userRowCounts(kit.db, user.id), none)
    assert.deepEqual(
      await userRowCounts(kit.db, other.id),
      Object.fromEntries(userTables.map(([table]) => [table, 1]))
    )
    assert.deepEqual(
      recorder.calls.map(({ method, args }) => [method, args]),
      [['accountDeleted', [{ id: user.id, email: 'person@example.test' }]]]
    )
    assert.lengthOf(events, 1)
    assert.deepInclude(events[0], { type: 'account.deleted', userId: user.id })
    assert.match((events[0] as { operationId: string }).operationId, /^[\da-f-]{36}$/)
  })

  test('deletes recorded sessions before the user after authentication is disabled', async ({
    assert,
  }) => {
    const user = await insertUser(kit)
    await seedAccountRows(kit, user.id, 'r')
    const users = makeUsersAdapter(kit.db, kit.hash)
    let checked = false
    const { account } = service({
      authentication: undefined,
      users: {
        ...users,
        async delete(id, trx) {
          const sessions = await trx.from('account_sessions').where('user_id', id)
          assert.lengthOf(sessions, 0)
          checked = true
          await users.delete!(id, trx)
        },
      },
    })
    await remove(account, user.id)
    assert.isTrue(checked)
    assert.isNull(await kit.db.from('users').where('id', user.id).first())
  })

  test('sent invitations are revoked by default or kept without an inviter', async ({ assert }) => {
    const revoking = await insertUser(kit)
    const keeping = await insertUser(kit, { email: 'keeper@example.test' })
    await seedAccountRows(kit, revoking.id, 'a')
    await seedAccountRows(kit, keeping.id, 'b')
    await kit.db
      .from('account_invitations')
      .where('email', 'invitee-b@example.test')
      .update({ expires_at: soon(kit) })
    await remove(service().account, revoking.id)
    assert.lengthOf(
      await kit.db.from('account_invitations').where('email', 'invitee-a@example.test'),
      0
    )

    const { account } = service({ accountDeletion: { invitations: 'keep' } })
    await remove(account, keeping.id)
    const kept = await kit.db
      .from('account_invitations')
      .where('email', 'invitee-b@example.test')
      .first()
    assert.isNull(kept.inviter_id)
    const admin = await insertUser(kit, { email: 'admin@example.test' })
    const page = await account.invitations.list({ actorId: admin.id })
    const [invited] = page.items
    assert.equal(invited.email, 'invitee-b@example.test')
    assert.isNull(invited.inviterId)
  })

  test('deletes residual access tokens after switching to sessions', async ({ assert }) => {
    const user = await insertUser(kit, { email: 'diana@example.test' })
    const other = await insertUser(kit, { email: 'clark@example.test' })
    await seedAccountRows(kit, user.id, 'diana')
    await seedAccountRows(kit, other.id, 'clark')
    const users = makeUsersAdapter(kit.db, kit.hash)
    const { account } = service({
      authentication: { strategy: 'session', guard: 'web' },
      users: {
        ...users,
        async delete(id, trx) {
          // Inspect the tokens before deleting the user so the cascade cannot mask a missing delete.
          assert.isEmpty(await trx.from('auth_access_tokens').where('tokenable_id', id))
          await users.delete!(id, trx)
        },
      },
    })
    await remove(account, user.id)
    assert.lengthOf(await kit.db.from('auth_access_tokens').where('tokenable_id', other.id), 1)
  })

  test('uses the configured token table without touching another guard’s tokens', async ({
    assert,
  }) => {
    const diana = await insertUser(kit, { email: 'diana@example.test' })
    const clark = await insertUser(kit, { email: 'clark@example.test' })
    const ids = [diana.id, clark.id]
    const schema = () => kit.db.connection().schema
    try {
      await schema().dropTable('auth_access_tokens')
      await schema().createTable('independent_accounts', (table) => {
        table.integer('id').unsigned().primary()
      })
      await schema().createTable('auth_access_tokens', (table) => {
        table.increments('id')
        table
          .integer('tokenable_id')
          .unsigned()
          .notNullable()
          .references('id')
          .inTable('independent_accounts')
        table.string('type').notNullable()
      })
      await schema().createTable('retained_access_tokens', (table) => {
        table.increments('id')
        table.integer('tokenable_id').unsigned().notNullable()
        table.string('type').notNullable()
      })
      await kit.db.table('independent_accounts').insert(ids.map((id) => ({ id })))
      const tokens = ids.map((tokenable_id) => ({ tokenable_id, type: accessTokenDefaults.type }))
      await kit.db.table('auth_access_tokens').insert(tokens)
      await kit.db.table('retained_access_tokens').insert(tokens)

      const { account } = service({
        authentication: { strategy: 'session', guard: 'web', tokenTable: 'retained_access_tokens' },
      })
      await remove(account, diana.id)
      assert.lengthOf(
        await kit.db.from('retained_access_tokens').where('tokenable_id', diana.id),
        0
      )
      assert.lengthOf(await kit.db.from('auth_access_tokens').where('tokenable_id', diana.id), 1)

      await remove(service({ authentication: undefined }).account, clark.id)
      assert.lengthOf(
        await kit.db.from('retained_access_tokens').where('tokenable_id', clark.id),
        1
      )
      assert.lengthOf(await kit.db.from('auth_access_tokens').where('tokenable_id', clark.id), 1)
    } finally {
      await schema().dropTableIfExists('retained_access_tokens')
      await schema().dropTableIfExists('auth_access_tokens')
      await schema().dropTableIfExists('independent_accounts')
      await resetSchema(kit)
    }
  })

  test('session apps without an access-token table delete accounts too', async ({ assert }) => {
    const user = await insertUser(kit)
    try {
      await kit.db.connection().schema.dropTable('auth_access_tokens')
      const { account } = service({ authentication: { strategy: 'session', guard: 'web' } })
      await remove(account, user.id)
      assert.isNull(await kit.db.from('users').where('id', user.id).first())
    } finally {
      await resetSchema(kit)
    }
  })

  test('the application hook runs in the transaction and its failure rolls everything back', async ({
    assert,
  }) => {
    const user = await insertUser(kit)
    await seedAccountRows(kit, user.id, 'a')
    const calls: Array<[AccountUser, boolean]> = []
    const { account, recorder } = service({
      onAccountDeletingTransaction: async (actor: AccountUser, trx: Trx) => {
        calls.push([actor, trx.isTransaction])
        await trx.from('users').where('id', actor.id).update({ email: 'renamed@example.test' })
        throw new Error('application refused')
      },
    })
    await assert.rejects(() => remove(account, user.id), /application refused/)
    assert.equal(calls[0][0].id, user.id)
    assert.isTrue(calls[0][1])
    const row = await kit.db.from('users').where('id', user.id).first()
    assert.equal(row.email, 'person@example.test')
    assert.deepEqual(
      await userRowCounts(kit.db, user.id),
      Object.fromEntries(userTables.map(([table]) => [table, 1]))
    )
    assert.lengthOf(recorder.calls, 0)
    assert.lengthOf(events, 0)

    const { account: plain } = service({
      onAccountDeletingTransaction: async (actor: AccountUser, trx: Trx) => {
        await trx.from('account_invitations').where('inviter_id', actor.id).update({ role: 'x' })
      },
    })
    await remove(plain, user.id)
    assert.isNull(await kit.db.from('users').where('id', user.id).first())
  })

  test('class cleanup keeps its receiver and rolls back a public deletion on failure', async ({
    assert,
  }) => {
    const user = await insertUser(kit)
    await seedAccountRows(kit, user.id, 'class')
    class Configuration {
      #failure = new Error('class cleanup refused')
      calls = 0
      async onAccountDeletingTransaction(actor: AccountUser, trx: Trx) {
        this.calls++
        await trx.from('users').where('id', actor.id).update({ email: 'changed@example.test' })
        throw this.#failure
      }
    }
    const input = Object.assign(
      new Configuration(),
      makeConfig({ users: makeUsersAdapter(kit.db, kit.hash), enabled: ['accountDeletion'] })
    )
    const account = accountKit(kit, defineConfig(input))
    await assert.rejects(() => remove(account, user.id), /class cleanup refused/)
    assert.equal(input.calls, 1)
    const row = await kit.db.from('users').where('id', user.id).first()
    assert.equal(row.email, 'person@example.test')
    assert.deepEqual(
      await userRowCounts(kit.db, user.id),
      Object.fromEntries(userTables.map(([table]) => [table, 1]))
    )
  })

  test('a wrong password deletes nothing', async ({ assert }) => {
    const user = await insertUser(kit)
    const { account } = service()
    await assert.rejects(
      () => account.accountData.delete({ actorId: user.id, currentPassword: 'wrong-password' }),
      E_ACCOUNT_KIT_IDENTITY_NOT_CONFIRMED
    )
    assert.isNotNull(await kit.db.from('users').where('id', user.id).first())
  })

  test('every attempt counts against the identity budget', async ({ assert }) => {
    const user = await insertUser(kit)
    const { account } = service({ throttle: { requests: 1, duration: '1m' } })
    await assert.rejects(
      () => account.accountData.delete({ actorId: user.id, currentPassword: 'wrong-password' }),
      E_ACCOUNT_KIT_IDENTITY_NOT_CONFIRMED
    )
    await assert.rejects(() => remove(account, user.id), E_ACCOUNT_KIT_THROTTLED)
    assert.isNotNull(await kit.db.from('users').where('id', user.id).first())
  })

  test('a password-less account needs an account_delete proof', async ({ assert }) => {
    const user = await insertUser(kit, { password: null })
    const { account, config } = service({
      enabled: ['accountDeletion', 'socialAuthentication', 'emailVerification'],
      registration: { availability: 'open' },
      socialAuthentication: { providers: { github: provider('s', 'a@github.test', true) } },
    })
    const exportProof = await issueRecentProof(kit, config, user.id, 'account_export')
    await assert.rejects(
      () => account.accountData.delete({ actorId: user.id, recentProof: exportProof }),
      E_ACCOUNT_KIT_SOCIAL_PROOF_INVALID
    )
    assert.isNotNull(await kit.db.from('users').where('id', user.id).first())
    const proof = await issueRecentProof(kit, config, user.id, 'account_delete')
    await account.accountData.delete({ actorId: user.id, recentProof: proof })
    assert.isNull(await kit.db.from('users').where('id', user.id).first())
  })

  test('a failed email is a delivery error after the lifecycle event still runs', async ({
    assert,
  }) => {
    const user = await insertUser(kit)
    const { account, recorder } = service()
    recorder.failOn('accountDeleted')
    await assert.rejects(() => remove(account, user.id), E_ACCOUNT_KIT_DELIVERY)
    assert.isNull(await kit.db.from('users').where('id', user.id).first())
    assert.lengthOf(events, 1)
  })

  test('a failed observer is a post-commit error after the email is still sent', async ({
    assert,
  }) => {
    const user = await insertUser(kit)
    const { account, recorder } = service({
      onLifecycleNotification: async () => {
        throw new Error('observer down')
      },
    })
    await assert.rejects(() => remove(account, user.id), E_ACCOUNT_KIT_POST_COMMIT)
    assert.isNull(await kit.db.from('users').where('id', user.id).first())
    assert.lengthOf(recorder.calls, 1)
  })

  test('a fault after commit still sends the email and reports the event', async ({ assert }) => {
    const user = await insertUser(kit)
    const failure = new Error('commit listener failed')
    const { account, recorder } = service({
      onAccountDeletingTransaction: async (_user: AccountUser, trx: Trx) => {
        trx.on('commit', () => {
          throw failure
        })
      },
    })
    const error = await remove(account, user.id).catch((caught: unknown) => caught)
    assert.instanceOf(error, E_ACCOUNT_KIT_POST_COMMIT)
    assert.equal((error as InstanceType<typeof E_ACCOUNT_KIT_POST_COMMIT>).cause, failure)
    assert.isNull(await kit.db.from('users').where('id', user.id).first())
    assert.lengthOf(recorder.calls, 1)
    assert.lengthOf(events, 1)
  })

  test('deletion needs the capability, an adapter delete and the email', async ({ assert }) => {
    const user = await insertUser(kit)
    await assert.rejects(
      () => remove(makeService(kit).account, user.id),
      E_ACCOUNT_KIT_CAPABILITY_DISABLED
    )
    const users = makeUsersAdapter(kit.db, kit.hash)
    const config = (overrides: Partial<AccountKitConfig>) =>
      defineConfig(makeConfig({ users, enabled: ['accountDeletion'], ...overrides }))
    assert.throws(
      () => config({ users: { ...users, delete: undefined } }),
      /users\.delete must be a function/
    )
    assert.throws(
      () =>
        config({
          notify: { ...makeService(kit).recorder.notify, accountDeleted: undefined as never },
        }),
      /notify\.accountDeleted must be a function/
    )
    assert.deepEqual(config({}).accountDeletion, { invitations: 'revoke' })
    assert.deepEqual(config({ accountDeletion: { invitations: 'keep' } }).accountDeletion, {
      invitations: 'keep',
    })
    assert.throws(
      () => config({ accountDeletion: { invitations: 'archive' as never } }),
      /accountDeletion\.invitations must be keep or revoke/
    )
    assert.throws(
      () => config({ accountDeletion: [] as never }),
      /accountDeletion must be an object/
    )
    for (const hook of ['exportAccountData', 'onAccountDeletingTransaction'] as const)
      assert.throws(
        () => config({ [hook]: 'yes' as never }),
        new RegExp(`${hook} must be a function`)
      )
  })
})

test.group('permanent account deletion with Lucid Soft Delete', (group) => {
  const kit = useTestApp(group)
  const events: LifecycleNotification[] = []
  group.setup(async () => {
    await kit.db.connection().schema.alterTable('users', (table) => {
      table.timestamp('deleted_at').nullable()
      table.string('full_name').nullable()
      table.string('role').nullable()
    })
  })
  group.each.setup(() => {
    events.length = 0
    SoftDeletingUser.hookCalls = []
    SoftDeletingUser.observeAfterDelete = undefined
  })
  group.each.teardown(() => {
    SoftDeletingUser.observeAfterDelete = undefined
  })
  const service = (invitations: 'keep' | 'revoke' = 'revoke') =>
    makeService(kit, {
      enabled: ['accountDeletion', 'invitations'],
      authentication: { strategy: 'access_tokens', guard: 'api' },
      users: createLucidAdapter(async () => SoftDeletingUser, {
        verifyPassword: async (stored, password) => stored === `hashed:${password}`,
      }),
      accountDeletion: { invitations },
      onLifecycleNotification: async (event) => void events.push(event),
    })

  for (const invitations of ['revoke', 'keep'] as const) {
    test(`physically deletes an active account with invitations ${invitations}`, async ({
      assert,
    }) => {
      const user = await SoftDeletingUser.create({
        email: 'person@example.test',
        password: 'password123',
        unverifiedEmail: null,
        emailVerifiedAt: null,
      })
      await seedAccountRows(kit, user.id, 'soft')
      SoftDeletingUser.hookCalls = []
      SoftDeletingUser.observeAfterDelete = async (model) => {
        assert.isTrue(model.$trx!.isTransaction)
        assert.isNull(await model.$trx!.from('users').where('id', user.id).first())
        assert.deepEqual(await userRowCounts(model.$trx!, user.id), none)
      }
      const { account, recorder } = service(invitations)
      await account.accountData.delete({ actorId: user.id, currentPassword: 'password123' })
      assert.isNull(await kit.db.from('users').where('id', user.id).first())
      assert.deepEqual(await userRowCounts(kit.db, user.id), none)
      const kept = await kit.db
        .from('account_invitations')
        .where('email', 'invitee-soft@example.test')
      assert.lengthOf(kept, invitations === 'keep' ? 1 : 0)
      if (invitations === 'keep') assert.isNull(kept[0].inviter_id)
      assert.deepEqual(SoftDeletingUser.hookCalls, ['beforeDelete', 'afterDelete'])
      assert.lengthOf(recorder.calls, 1)
      assert.lengthOf(events, 1)
    })
  }

  test('ordinary model deletion retains its soft-deleted row', async ({ assert }) => {
    const user = await SoftDeletingUser.create({
      email: 'person@example.test',
      password: 'password123',
      unverifiedEmail: null,
      emailVerifiedAt: null,
    })
    const model = await SoftDeletingUser.findOrFail(user.id)
    await model.delete()
    const row = await kit.db.from('users').where('id', user.id).first()
    assert.isNotNull(row)
    assert.isNotNull(row.deleted_at)
    assert.isNull(await SoftDeletingUser.find(user.id))
  })

  test('afterDelete failure restores the physical row and all package rows', async ({ assert }) => {
    const user = await SoftDeletingUser.create({
      email: 'person@example.test',
      password: 'password123',
      unverifiedEmail: null,
      emailVerifiedAt: null,
    })
    await seedAccountRows(kit, user.id, 'undo')
    SoftDeletingUser.hookCalls = []
    const original = await kit.db.from('users').where('id', user.id).first()
    const sentinel = new Error('physical deletion afterDelete rollback sentinel')
    let observedPhysicalWrite = false
    SoftDeletingUser.observeAfterDelete = async (model) => {
      assert.isTrue(model.$trx!.isTransaction)
      assert.isNull(await model.$trx!.from('users').where('id', user.id).first())
      assert.deepEqual(await userRowCounts(model.$trx!, user.id), none)
      observedPhysicalWrite = true
      throw sentinel
    }
    const { account, recorder } = service()
    const error = await account.accountData
      .delete({ actorId: user.id, currentPassword: 'password123' })
      .catch((caught: unknown) => caught)
    assert.strictEqual(error, sentinel)
    assert.isTrue(observedPhysicalWrite)
    const restored = await kit.db.from('users').where('id', user.id).first()
    assert.deepEqual(restored, original)
    assert.isNull(restored.deleted_at)
    assert.deepEqual(
      await userRowCounts(kit.db, user.id),
      Object.fromEntries(userTables.map(([table]) => [table, 1]))
    )
    assert.deepEqual(SoftDeletingUser.hookCalls, ['beforeDelete', 'afterDelete'])
    assert.lengthOf(recorder.calls, 0)
    assert.lengthOf(events, 0)
  })
})
