import { test } from '@japa/runner'
import { E_ACCOUNT_KIT_INVALID_SESSION, E_ACCOUNT_KIT_SESSION_NOT_FOUND } from '../src/errors.ts'
import type { AuthenticationConfig, UserId } from '../src/types.ts'
import { useTestApp } from './helpers/app.ts'
import { testEngine } from './helpers/dialect.ts'
import { insertUser, makeService, tokenFrom } from './helpers/fakes.ts'

const table = 'shared_access_tokens'
const userTokenType = 'user_api_token'
const otherTokenType = 'organisation_api_token'

test.group('shared access token table', (group) => {
  const kit = useTestApp(group)
  group.setup(async () => {
    const schema = kit.db.connection().schema
    await schema.dropTableIfExists(table)
    // The host table stores tokens for multiple models, so the owner column cannot reference users.
    await schema.createTable(table, (tokens) => {
      tokens.increments('id')
      tokens.integer('tokenable_id').unsigned().notNullable()
      tokens.string('type').notNullable()
      tokens.string('name').notNullable()
      tokens.timestamp('created_at').nullable()
      tokens.timestamp('last_used_at').nullable()
      tokens.timestamp('expires_at').nullable()
    })
  })
  group.each.setup(async () => {
    await kit.db.from(table).delete()
  })

  const service = (authentication: Partial<AuthenticationConfig> = {}) =>
    makeService(kit, {
      enabled: [
        'accountDeletion',
        'dataExport',
        'emailPasswordManagement',
        'emailVerification',
        'passwordReset',
        'sessionManagement',
      ],
      authentication: {
        strategy: 'access_tokens',
        guard: 'api',
        tokenTable: table,
        tokenType: userTokenType,
        ...authentication,
      },
    })

  async function token(userId: UserId, name: string, type = userTokenType) {
    await kit.db.table(table).insert({ tokenable_id: userId, type, name })
    const row = await kit.db.from(table).select('id').where('name', name).firstOrFail()
    return { userId, tokenId: Number(row.id) }
  }

  async function remainingIds() {
    const rows = await kit.db.from(table).select('id').orderBy('id')
    return rows.map(({ id }) => Number(id))
  }

  test('only authenticates, lists, exports and revokes tokens of the configured type', async ({
    assert,
  }) => {
    const { id } = await insertUser(kit)
    const { account } = service()
    const current = await token(id, 'Phone')
    const foreign = await token(id, 'Organisation', otherTokenType)
    const laptop = await token(id, 'Laptop')

    const accepted = await account.authentication.current(current)
    assert.equal(accepted.id, id)
    await assert.rejects(
      () => account.authentication.current(foreign),
      E_ACCOUNT_KIT_INVALID_SESSION
    )
    const signIns = await account.authentication.sessions.list({ current })
    assert.deepEqual(
      signIns.map(({ id: tokenId }) => tokenId),
      [laptop.tokenId, current.tokenId]
    )
    const exported = await account.accountData.export({
      actorId: id,
      currentPassword: 'password123',
    })
    assert.deepEqual(
      exported.accessTokens?.map(({ id: tokenId }) => Number(tokenId)),
      [current.tokenId, laptop.tokenId]
    )

    await assert.rejects(
      () => account.authentication.sessions.revoke({ current, id: foreign.tokenId }),
      E_ACCOUNT_KIT_SESSION_NOT_FOUND
    )
    assert.deepEqual(
      await account.authentication.sessions.revoke({ current, id: laptop.tokenId }),
      {
        current: false,
      }
    )
    await token(id, 'Tablet')
    assert.deepEqual(await account.authentication.sessions.revokeOthers({ current }), { count: 1 })
    assert.deepEqual(await remainingIds(), [current.tokenId, foreign.tokenId])
    await account.authentication.sessions.revokeAll({ current })
    assert.deepEqual(await remainingIds(), [foreign.tokenId])
    await token(id, 'Watch')
    assert.deepEqual(await account.authentication.sessions.revokeAllForUser({ userId: id }), {
      revokedCount: 1,
    })
    assert.deepEqual(await remainingIds(), [foreign.tokenId])
  })

  test('password changes and resets leave the other provider’s token alone', async ({ assert }) => {
    const user = await insertUser(kit)
    const { account, recorder } = service()
    const kept = await token(user.id, 'Phone')
    const foreign = await token(user.id, 'Organisation', otherTokenType)
    await token(user.id, 'Laptop')
    await account.emailPasswordManagement.changePassword({
      actorId: user.id,
      currentPassword: 'password123',
      newPassword: 'new-password123',
      keepCurrent: { tokenId: kept.tokenId },
    })
    assert.deepEqual(await remainingIds(), [kept.tokenId, foreign.tokenId])

    await account.passwordReset.request({ email: user.email, clientKey: 'shared-table' })
    const sent = recorder.calls.find(({ method }) => method === 'passwordResetProvision')!
    const resetToken = tokenFrom(sent.args[1])
    await account.passwordReset.reset({ token: resetToken, password: 'another-password123' })
    assert.deepEqual(await remainingIds(), [foreign.tokenId])
  })

  for (const strategy of ['access_tokens', 'session'] as const) {
    test(`deletion preserves other owners’ tokens under ${strategy}`, async ({ assert }) => {
      const { id } = await insertUser(kit)
      const other = await insertUser(kit, { email: 'other@example.test' })
      const { account } = service({ strategy, guard: strategy === 'session' ? 'web' : 'api' })
      await token(id, 'Phone')
      const foreign = await token(id, 'Organisation', otherTokenType)
      const otherUser = await token(other.id, 'Other user')
      await account.accountData.delete({ actorId: id, currentPassword: 'password123' })
      assert.isNull(await kit.db.from('users').where('id', id).first())
      assert.deepEqual(await remainingIds(), [foreign.tokenId, otherUser.tokenId])
    })
  }

  test('colliding user and token ids stay scoped on authentication and keepCurrent', async ({
    assert,
  }) => {
    const first = await insertUser(kit, { email: 'first@example.test' })
    const second = await insertUser(kit, { email: 'second@example.test' })
    const { account } = service()

    // Insert a token for `second` whose row id collides with `first.id`, and a token for `first`
    // whose row id collides with `second.id`. `second` also owns a token with an unrelated id, so
    // dropping the owner scope from the password change would delete it.
    const unrelatedId = 1_000_000
    await kit.db.table(table).insert([
      { id: first.id, tokenable_id: second.id, type: userTokenType, name: 'Second colliding' },
      { id: second.id, tokenable_id: first.id, type: userTokenType, name: 'First colliding' },
      { id: unrelatedId, tokenable_id: second.id, type: userTokenType, name: 'Second unrelated' },
    ])

    // Swapping `userId` and `tokenId` fails closed: neither user owns the token matching their own id.
    await assert.rejects(
      () => account.authentication.current({ userId: first.id, tokenId: first.id }),
      E_ACCOUNT_KIT_INVALID_SESSION
    )
    await assert.rejects(
      () => account.authentication.current({ userId: second.id, tokenId: second.id }),
      E_ACCOUNT_KIT_INVALID_SESSION
    )

    // Passing `second`'s token id (which equals `first.id`) to `first`'s `keepCurrent` ends all of
    // `first`'s tokens and leaves both of `second`'s tokens intact.
    await account.emailPasswordManagement.changePassword({
      actorId: first.id,
      currentPassword: 'password123',
      newPassword: 'new-password123',
      keepCurrent: { tokenId: first.id },
    })
    assert.deepEqual(await remainingIds(), [Number(first.id), unrelatedId])
    const surviving = await account.authentication.current({
      userId: second.id,
      tokenId: first.id,
    })
    assert.equal(surviving.id, second.id)
  })

  test('locking rechecks token ownership if the type changes after the first read', async ({
    assert,
  }) => {
    const { id } = await insertUser(kit)
    const current = await token(id, 'Phone')
    const { account } = service({
      async canAccess(_user, trx) {
        await trx.from(table).where('id', current.tokenId).update({ type: otherTokenType })
        return true
      },
    })
    await assert.rejects(
      () =>
        account.authentication.withCurrent(current, async () =>
          assert.fail('accepted changed token')
        ),
      E_ACCOUNT_KIT_INVALID_SESSION
    )
  }).skip(testEngine === 'sqlite', 'SQLite serialises writers instead of re-locking token rows')
})
