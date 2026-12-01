import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import { consumeUserToken, transaction } from '../src/db.ts'
import { useTestApp } from './helpers/app.ts'
import { insertUser, makeService, makeUsersAdapter, tokenFrom } from './helpers/fakes.ts'
import {
  E_ACCOUNT_KIT_EMAIL_ALREADY_REGISTERED,
  E_ACCOUNT_KIT_INVALID_TOKEN,
  E_ACCOUNT_KIT_POST_COMMIT,
  E_ACCOUNT_KIT_UNVERIFIED_EMAIL,
} from '../src/errors.ts'
import { dbTime } from './helpers/db_time.ts'

test.group('identity creation contract', (group) => {
  const kit = useTestApp(group)

  test('stores only a hash and consumes email verification proof once', async ({ assert }) => {
    const user = await insertUser(kit, { verified: false })
    const { account, recorder } = makeService(kit)
    await account.emailVerification.send({ userId: user.id })
    const token = tokenFrom(recorder.calls[0].args[1])
    const row = await kit.db
      .from('email_verification_tokens')
      .where('tokenable_id', user.id)
      .first()
    assert.exists(row)
    assert.notEqual(row.hash, token)
    assert.equal(
      await account.emailVerification.complete({ token, password: 'NewPassword123' }),
      'verified'
    )
    await assert.rejects(
      () => account.emailVerification.complete({ token, password: 'NewPassword123' }),
      E_ACCOUNT_KIT_INVALID_TOKEN
    )
  })

  test('password change preserves the current activation proof for an unclaimed account', async ({
    assert,
  }) => {
    const user = await insertUser(kit, { email: 'peter.parker@example.test', verified: false })
    const { account, recorder } = makeService(kit)
    await account.emailVerification.send({ userId: user.id })
    const token = tokenFrom(recorder.calls[0].args[1])
    await account.emailPasswordManagement.changePassword({
      actorId: user.id,
      currentPassword: 'password123',
      newPassword: 'NewPassword123',
    })
    assert.isTrue(await account.emailVerification.inspect({ token }))
    assert.equal(
      await account.emailVerification.complete({ token, password: 'ClaimPassword456' }),
      'verified'
    )
  })

  test('the generated verification table rejects an unsupported proof purpose', async ({
    assert,
  }) => {
    const user = await insertUser(kit, { email: 'peter.parker@example.test', verified: false })
    const { account } = makeService(kit)
    await account.emailVerification.send({ userId: user.id })
    const proof = await kit.db
      .from('email_verification_tokens')
      .where('tokenable_id', user.id)
      .firstOrFail()
    for (const purpose of ['unsupported', 'ACTIVATION'])
      await assert.rejects(
        () => kit.db.from('email_verification_tokens').where('id', proof.id).update({ purpose }),
        /check constraint|purpose_check/i
      )
    const persisted = await kit.db
      .from('email_verification_tokens')
      .where('id', proof.id)
      .firstOrFail()
    assert.equal(persisted.purpose, 'activation')
  })

  test('a failed activation write rolls back proof consumption and state together', async ({
    assert,
  }) => {
    const user = await insertUser(kit, { verified: false })
    const users = makeUsersAdapter(kit.db, kit.hash)
    const { account, recorder } = makeService(kit, {
      users: {
        ...users,
        markEmailVerified: async () => {
          throw new Error('activation write failed')
        },
      },
    })
    await account.emailVerification.send({ userId: user.id })
    const token = tokenFrom(recorder.calls[0].args[1])
    await assert.rejects(
      () => account.emailVerification.complete({ token, password: 'NewPassword123' }),
      /activation write failed/
    )
    assert.lengthOf(
      await kit.db.from('email_verification_tokens').where('tokenable_id', user.id),
      1
    )
    const pending = await kit.db.from('users').where('id', user.id).first()
    assert.equal(pending.unverified_email, pending.email)
    assert.isNull(pending.email_verified_at)
    assert.equal(
      await makeService(kit).account.emailVerification.complete({
        token,
        password: 'NewPassword123',
      }),
      'verified'
    )
  })

  test('token consumption removes the live proof atomically before account-state writes', async ({
    assert,
  }) => {
    const user = await insertUser(kit, { verified: false })
    const { account, config, recorder } = makeService(kit)
    await account.emailVerification.send({ userId: user.id })
    const token = tokenFrom(recorder.calls[0].args[1])
    await transaction(kit.db, async (trx) => {
      await consumeUserToken(trx, config, 'email_verification_tokens', token, () => true)
      await assert.rejects(
        () => consumeUserToken(trx, config, 'email_verification_tokens', token, () => true),
        E_ACCOUNT_KIT_INVALID_TOKEN
      )
    })
  })

  test('inactive email change updates both addresses and supersedes the old proof', async ({
    assert,
  }) => {
    const user = await insertUser(kit, { verified: false })
    const { account, recorder } = makeService(kit)
    await account.emailVerification.send({ userId: user.id })
    const oldProof = tokenFrom(recorder.calls[0].args[1])
    await account.emailPasswordManagement.requestEmailChange({
      actorId: user.id,
      currentPassword: 'password123',
      newEmail: 'next@example.test',
    })
    const pending = await kit.db.from('users').where('id', user.id).first()
    assert.equal(pending.email, 'next@example.test')
    assert.equal(pending.unverified_email, 'next@example.test')
    assert.isNull(pending.email_verified_at)
    await assert.rejects(
      () => account.emailVerification.complete({ token: oldProof, password: 'NewPassword123' }),
      E_ACCOUNT_KIT_INVALID_TOKEN
    )
    const newProof = tokenFrom(recorder.calls.at(-1)!.args[1])
    await assert.rejects(
      () => account.emailPasswordManagement.completeEmailChange({ token: newProof }),
      E_ACCOUNT_KIT_INVALID_TOKEN
    )
    assert.equal(
      await account.emailVerification.complete({ token: newProof, password: 'NewPassword123' }),
      'verified'
    )
    const changed = await kit.db.from('users').where('id', user.id).first()
    assert.equal(changed.email, 'next@example.test')
    assert.isNull(changed.unverified_email)
  })

  test('inactive email write revokes credentials transactionally and rolls back on callback failure', async ({
    assert,
  }) => {
    const user = await insertUser(kit, { verified: false })
    let called = false
    const { account } = makeService(kit, {
      onCredentialsChangedTransaction: async (_account, context, trx) => {
        called = true
        assert.equal(context.operation, 'email_change')
        const row = await trx.from('users').where('id', user.id).first()
        assert.equal(row.email, 'next@example.test')
        throw new Error('revocation failed')
      },
    })
    await assert.rejects(
      () =>
        account.emailPasswordManagement.requestEmailChange({
          actorId: user.id,
          currentPassword: 'password123',
          newEmail: 'next@example.test',
        }),
      /revocation failed/
    )
    assert.isTrue(called)
    const after = await kit.db.from('users').where('id', user.id).first()
    assert.equal(after.email, user.email)
    assert.equal(after.unverified_email, user.email)
    assert.lengthOf(await kit.db.from('email_verification_tokens'), 0)
  })

  test('inactive email write calls the post-commit credential hook with refreshed state', async ({
    assert,
  }) => {
    const user = await insertUser(kit, { verified: false })
    let callbackUser: { email: string; unverifiedEmail: string | null } | undefined
    const { account, recorder } = makeService(kit, {
      onCredentialsChanged: async (current, context) => {
        assert.equal(context.operation, 'email_change')
        const persisted = await kit.db.from('users').where('id', user.id).first()
        assert.equal(persisted.email, 'next@example.test')
        assert.equal(persisted.unverified_email, 'next@example.test')
        callbackUser = current
      },
    })
    await account.emailPasswordManagement.requestEmailChange({
      actorId: user.id,
      currentPassword: 'password123',
      newEmail: 'next@example.test',
    })
    assert.equal(callbackUser?.email, 'next@example.test')
    assert.equal(callbackUser?.unverifiedEmail, 'next@example.test')
    const noticeUser = recorder.calls.find((call) => call.method === 'accountActivationProvision')
      ?.args[0] as { email: string; unverifiedEmail: string | null }
    assert.equal(noticeUser.email, 'next@example.test')
    assert.equal(noticeUser.unverifiedEmail, 'next@example.test')
  })

  test('inactive post-commit hook failure still delivers the proof after commit', async ({
    assert,
  }) => {
    const user = await insertUser(kit, { verified: false })
    const { account, recorder } = makeService(kit, {
      onCredentialsChanged: async () => {
        throw new Error('observer failed')
      },
    })
    try {
      await account.emailPasswordManagement.requestEmailChange({
        actorId: user.id,
        currentPassword: 'password123',
        newEmail: 'next@example.test',
      })
      assert.fail('expected committed observer failure')
    } catch (error) {
      assert.instanceOf(error, E_ACCOUNT_KIT_POST_COMMIT)
      assert.isTrue((error as InstanceType<typeof E_ACCOUNT_KIT_POST_COMMIT>).committed)
    }
    assert.deepEqual(
      recorder.calls.map((call) => call.method),
      ['accountActivationProvision']
    )
    const changed = await kit.db.from('users').where('id', user.id).first()
    assert.equal(changed.email, 'next@example.test')
    assert.equal(changed.unverified_email, 'next@example.test')
    assert.lengthOf(
      await kit.db.from('email_verification_tokens').where('tokenable_id', user.id),
      1
    )
  })

  test('active pending change keeps credential callback until proof completion', async ({
    assert,
  }) => {
    const user = await insertUser(kit)
    const observed: string[] = []
    const { account, recorder } = makeService(kit, {
      onCredentialsChanged: async (current) => {
        observed.push(current.email)
      },
    })
    await account.emailPasswordManagement.requestEmailChange({
      actorId: user.id,
      currentPassword: 'password123',
      newEmail: 'next@example.test',
    })
    assert.deepEqual(observed, [])
    const proof = tokenFrom(recorder.calls[0].args[2])
    await account.emailPasswordManagement.completeEmailChange({ token: proof })
    assert.deepEqual(observed, ['next@example.test'])
  })

  test('inactive email write translates a raced unique-address conflict', async ({ assert }) => {
    const user = await insertUser(kit, { verified: false })
    await insertUser(kit, { email: 'taken@example.test' })
    const users = makeUsersAdapter(kit.db, kit.hash)
    const { account } = makeService(kit, {
      users: {
        ...users,
        findByEmail: async (email, trx) =>
          email === 'taken@example.test' ? null : users.findByEmail(email, trx),
      },
    })
    await assert.rejects(
      () =>
        account.emailPasswordManagement.requestEmailChange({
          actorId: user.id,
          currentPassword: 'password123',
          newEmail: 'taken@example.test',
        }),
      E_ACCOUNT_KIT_EMAIL_ALREADY_REGISTERED
    )
  })

  test('activation resend cannot replace a pending email-change proof', async ({ assert }) => {
    const user = await insertUser(kit)
    const { account, recorder } = makeService(kit)
    await account.emailPasswordManagement.requestEmailChange({
      actorId: user.id,
      currentPassword: 'password123',
      newEmail: 'next@example.test',
    })
    const proof = tokenFrom(recorder.calls[0].args[2])
    assert.equal(await account.emailVerification.send({ userId: user.id }), 'already_verified')
    assert.equal(recorder.calls.length, 1)
    await assert.rejects(
      () => account.emailVerification.complete({ token: proof, password: 'NewPassword123' }),
      E_ACCOUNT_KIT_INVALID_TOKEN
    )
    const changed = await account.emailPasswordManagement.completeEmailChange({ token: proof })
    assert.equal(changed.email, 'next@example.test')
  })

  test('refuses activation resend for an unconfirmed address with a live pending change', async ({
    assert,
  }) => {
    const user = await insertUser(kit, { email: 'diana.prince@example.test' })
    await kit.db.from('users').where('id', user.id).update({ email_verified_at: null })
    const { account, recorder } = makeService(kit)
    const newEmail = 'wonder.woman@example.test'
    await account.emailPasswordManagement.requestEmailChange({
      actorId: user.id,
      currentPassword: 'password123',
      newEmail,
    })
    const proof = tokenFrom(recorder.calls[0].args[2])
    assert.isTrue(await account.emailPasswordManagement.inspectEmailChange({ token: proof }))
    const before = await kit.db
      .from('email_verification_tokens')
      .where('tokenable_id', user.id)
      .firstOrFail()

    await assert.rejects(
      () => account.emailVerification.send({ userId: user.id }),
      E_ACCOUNT_KIT_UNVERIFIED_EMAIL
    )

    const after = await kit.db
      .from('email_verification_tokens')
      .where('tokenable_id', user.id)
      .firstOrFail()
    assert.deepEqual(after, before)
    assert.lengthOf(recorder.calls, 1)
    assert.equal(recorder.calls[0].method, 'emailChangeProvision')
    const verified = await account.emailPasswordManagement.completeEmailChange({ token: proof })
    assert.equal(verified.email, newEmail)
    assert.isNotNull(verified.emailVerifiedAt)
  })

  test('inactive activation resend suppresses then replaces its pending activation proof', async ({
    assert,
  }) => {
    const user = await insertUser(kit, { verified: false })
    const { account, recorder } = makeService(kit)
    await account.emailPasswordManagement.requestEmailChange({
      actorId: user.id,
      currentPassword: 'password123',
      newEmail: 'next@example.test',
    })
    const oldProof = tokenFrom(recorder.calls[0].args[1])
    assert.equal(await account.emailVerification.send({ userId: user.id }), 'sent')
    assert.lengthOf(recorder.calls, 1)
    await kit.db
      .from('email_verification_tokens')
      .where('tokenable_id', user.id)
      .update({
        created_at: dbTime(kit, DateTime.utc().minus({ minutes: 2 })),
      })
    assert.equal(await account.emailVerification.send({ userId: user.id }), 'sent')
    const activationProof = tokenFrom(recorder.calls.at(-1)!.args[1])
    await assert.rejects(
      () => account.emailVerification.complete({ token: oldProof, password: 'NewPassword123' }),
      E_ACCOUNT_KIT_INVALID_TOKEN
    )
    assert.equal(
      await account.emailVerification.complete({
        token: activationProof,
        password: 'NewPassword123',
      }),
      'verified'
    )
  })

  test('email-change completion rejects an activation-purpose proof for the pending address', async ({
    assert,
  }) => {
    const user = await insertUser(kit)
    const { account, recorder } = makeService(kit)
    await account.emailPasswordManagement.requestEmailChange({
      actorId: user.id,
      currentPassword: 'password123',
      newEmail: 'next@example.test',
    })
    const proof = tokenFrom(recorder.calls[0].args[2])
    await kit.db
      .from('email_verification_tokens')
      .where('tokenable_id', user.id)
      .update({ purpose: 'activation' })
    await assert.rejects(
      () => account.emailPasswordManagement.completeEmailChange({ token: proof }),
      E_ACCOUNT_KIT_INVALID_TOKEN
    )
    const after = await kit.db.from('users').where('id', user.id).first()
    assert.equal(after.email, user.email)
    assert.equal(after.unverified_email, 'next@example.test')
  })

  test('email-change proof remains bound to the current confirmed address', async ({ assert }) => {
    const user = await insertUser(kit)
    const { account, recorder } = makeService(kit)
    await account.emailPasswordManagement.requestEmailChange({
      actorId: user.id,
      currentPassword: 'password123',
      newEmail: 'next@example.test',
    })
    const proof = tokenFrom(recorder.calls[0].args[2])
    await kit.db.from('users').where('id', user.id).update({ email: 'other@example.test' })
    await assert.rejects(
      () => account.emailPasswordManagement.completeEmailChange({ token: proof }),
      E_ACCOUNT_KIT_INVALID_TOKEN
    )
  })

  test('cancelling a pending change invalidates its proof while retaining the confirmed email', async ({
    assert,
  }) => {
    const user = await insertUser(kit)
    const { account, recorder } = makeService(kit)
    await account.emailPasswordManagement.requestEmailChange({
      actorId: user.id,
      currentPassword: 'password123',
      newEmail: 'next@example.test',
    })
    const proof = tokenFrom(recorder.calls[0].args[2])
    await account.emailPasswordManagement.requestEmailChange({
      actorId: user.id,
      currentPassword: 'password123',
      newEmail: user.email,
    })
    const after = await kit.db.from('users').where('id', user.id).first()
    assert.equal(after.email, user.email)
    assert.isNull(after.unverified_email)
    assert.lengthOf(await kit.db.from('email_verification_tokens'), 0)
    await assert.rejects(
      () => account.emailPasswordManagement.completeEmailChange({ token: proof }),
      E_ACCOUNT_KIT_INVALID_TOKEN
    )
  })

  test('password change clears a distinct pending address but keeps an inactive address pending', async ({
    assert,
  }) => {
    const active = await insertUser(kit)
    const inactive = await insertUser(kit, { verified: false, email: 'inactive@example.test' })
    const { account } = makeService(kit)
    await account.emailPasswordManagement.requestEmailChange({
      actorId: active.id,
      currentPassword: 'password123',
      newEmail: 'next@example.test',
    })
    await account.emailPasswordManagement.changePassword({
      actorId: active.id,
      currentPassword: 'password123',
      newPassword: 'newPassword123',
    })
    await account.emailPasswordManagement.changePassword({
      actorId: inactive.id,
      currentPassword: 'password123',
      newPassword: 'newPassword123',
    })
    const activeAfter = await kit.db.from('users').where('id', active.id).first()
    assert.isNull(activeAfter.unverified_email)
    const stillInactive = await kit.db.from('users').where('id', inactive.id).first()
    assert.equal(stillInactive.unverified_email, stillInactive.email)
  })

  test('password reset clears a distinct pending address but activates equal inactive state', async ({
    assert,
  }) => {
    const active = await insertUser(kit)
    const inactive = await insertUser(kit, { verified: false, email: 'inactive@example.test' })
    const { account, recorder } = makeService(kit)
    await account.emailPasswordManagement.requestEmailChange({
      actorId: active.id,
      currentPassword: 'password123',
      newEmail: 'next@example.test',
    })
    await account.passwordReset.request({ email: active.email, clientKey: 'active-client' })
    const activeToken = tokenFrom(recorder.calls.at(-1)!.args[1])
    await account.passwordReset.reset({ token: activeToken, password: 'newPassword123' })
    const activeAfter = await kit.db.from('users').where('id', active.id).first()
    assert.isNull(activeAfter.unverified_email)
    await account.passwordReset.request({ email: inactive.email, clientKey: 'inactive-client' })
    const inactiveToken = tokenFrom(recorder.calls.at(-1)!.args[1])
    await account.passwordReset.reset({ token: inactiveToken, password: 'newPassword123' })
    const inactiveAfter = await kit.db.from('users').where('id', inactive.id).first()
    assert.isNull(inactiveAfter.unverified_email)
  })
})
