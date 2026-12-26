import { DateTime } from 'luxon'
import { test } from '@japa/runner'
import { E_ACCOUNT_KIT_AUTHORIZATION, E_ACCOUNT_KIT_INVALID_INPUT } from '../src/errors.ts'
import { hashToken } from '../src/tokens.ts'
import { useTestApp } from './helpers/app.ts'
import { invitationHelpers } from './helpers/invitations.ts'
import { allowAll, tokenFrom } from './helpers/fakes.ts'
import { dbTime } from './helpers/db_time.ts'

test.group('invitations.list and inspect', (group) => {
  const kit = useTestApp(group)

  const { createActor, service } = invitationHelpers(kit)

  test('lists only live invitations in creation order without token material', async ({
    assert,
  }) => {
    const actor = await createActor()
    const { account } = service()
    const first = await account.invitations.send({
      actorId: actor.id,
      email: 'first@example.test',
      role: 'user',
    })
    const second = await account.invitations.send({
      actorId: actor.id,
      email: 'second@example.test',
      role: 'admin',
    })
    const expired = await account.invitations.send({
      actorId: actor.id,
      email: 'expired@example.test',
      role: 'user',
    })
    await kit.db
      .from('account_invitations')
      .where('id', first.id)
      .update({ created_at: dbTime(kit, DateTime.utc().minus({ days: 2 })) })
    await kit.db
      .from('account_invitations')
      .where('id', second.id)
      .update({ created_at: dbTime(kit, DateTime.utc().minus({ days: 1 })) })
    await kit.db
      .from('account_invitations')
      .where('id', expired.id)
      .update({ expires_at: dbTime(kit, DateTime.utc().minus({ seconds: 1 })) })
    const listed = await account.invitations.list({ actorId: actor.id })
    assert.deepEqual(
      listed.items.map((item) => item.id),
      [first.id, second.id]
    )
    assert.equal(listed.items[0].email, first.email)
    assert.equal(listed.items[1].role, second.role)
    assert.isNull(listed.nextCursor)
    assert.isUndefined((listed.items[0] as never as { tokenHash?: string }).tokenHash)
  })

  test('list requires a known actor and exact true authorization', async ({ assert }) => {
    const actor = await createActor()
    const { account } = service({
      authorize: { ...allowAll, listInvitations: async () => undefined as never },
    })
    await assert.rejects(
      () => account.invitations.list({ actorId: 99999 }),
      E_ACCOUNT_KIT_INVALID_INPUT
    )
    await assert.rejects(
      () => account.invitations.list({ actorId: actor.id }),
      E_ACCOUNT_KIT_AUTHORIZATION
    )
  })

  test('inspect reveals only the live email, role and scope without consuming the token', async ({
    assert,
  }) => {
    const actor = await createActor()
    const { account, recorder } = service()
    await account.invitations.send({
      actorId: actor.id,
      email: '  PERSON@EXAMPLE.TEST ',
      role: 'admin',
    })
    const raw = tokenFrom(recorder.calls[0].args[1])
    const expected = { email: 'person@example.test', role: 'admin', scope: null }
    assert.deepEqual(await account.invitations.inspect({ token: raw }), expected)
    assert.deepEqual(await account.invitations.inspect({ token: raw }), expected)
    const row = await kit.db.from('account_invitations').where('token_hash', hashToken(raw)).first()
    assert.isNotNull(row)
  })

  test('inspect returns null for malformed, unknown, and expired tokens without mutating rows', async ({
    assert,
  }) => {
    const actor = await createActor()
    const { account, recorder } = service()
    await account.invitations.send({ actorId: actor.id, email: 'new@example.test', role: 'user' })
    const raw = tokenFrom(recorder.calls[0].args[1])
    for (const value of [null, 42, '', 'invalid'])
      assert.isNull(await account.invitations.inspect({ token: value as never }))
    assert.isNull(await account.invitations.inspect({ token: 'a'.repeat(43) }))
    await kit.db
      .from('account_invitations')
      .where('token_hash', hashToken(raw))
      .update({ expires_at: dbTime(kit, DateTime.utc().minus({ seconds: 1 })) })
    assert.isNull(await account.invitations.inspect({ token: raw }))
    assert.lengthOf(await kit.db.from('account_invitations'), 1)
  })
})
