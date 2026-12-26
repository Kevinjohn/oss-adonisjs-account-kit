import { test, timeTravel } from '@japa/runner'
import { DateTime } from 'luxon'
import { resolveConfig as defineConfig } from '../src/config.ts'
import {
  E_ACCOUNT_KIT_DELIVERY,
  E_ACCOUNT_KIT_INVALID_INPUT,
  E_ACCOUNT_KIT_UNVERIFIED_EMAIL,
  E_ACCOUNT_KIT_INVALID_TOKEN,
  E_ACCOUNT_KIT_POST_COMMIT,
  E_ACCOUNT_KIT_PROVIDER_CONFIRMATION_REQUIRED,
  E_ACCOUNT_KIT_THROTTLED,
} from '../src/errors.ts'
import { lockRow, transaction } from '../src/db.ts'
import { generateToken, hashToken } from '../src/tokens.ts'
import { useTestApp } from './helpers/app.ts'
import { verificationHelpers } from './helpers/verification.ts'
import {
  accountKit,
  insertUser,
  makeConfig,
  makeNotify,
  makeService,
  makeUsersAdapter,
  tokenFrom,
} from './helpers/fakes.ts'
import { faultAfterCommit } from './helpers/fault_after_commit.ts'
import { locksRows } from './helpers/dialect.ts'
import { dbTime } from './helpers/db_time.ts'
test.group('emailVerification.send', (group) => {
  const kit = useTestApp(group)

  const { createUser, service } = verificationHelpers(kit)

  test('notifies an unverified user with a stored hashed proof', async ({ assert }) => {
    const id = await createUser()
    const { account, recorder } = service({ expiresIn: { emailVerification: '2h' } })
    assert.equal(await account.emailVerification.send({ userId: id }), 'sent')
    assert.lengthOf(recorder.calls, 1)
    assert.equal(recorder.calls[0].method, 'accountActivationProvision')
    const [user, url] = recorder.calls[0].args
    assert.equal((user as { id: number }).id, id)
    const token = tokenFrom(url)
    const proof = await kit.db.from('email_verification_tokens').where('tokenable_id', id).first()
    assert.equal(proof.email, 'person@example.test')
    assert.notEqual(proof.hash, token)
  })

  test('issues a password claim for an active account with no confirmation or pending address', async ({
    assert,
  }) => {
    const active = await insertUser(kit, { email: 'diana.prince@example.test' })
    await kit.db.from('users').where('id', active.id).update({ email_verified_at: null })

    const { account, recorder } = service()
    assert.equal(await account.emailVerification.send({ userId: active.id }), 'sent')
    assert.lengthOf(recorder.calls, 1)
    const token = tokenFrom(recorder.calls[0].args[1])
    const proof = await kit.db
      .from('email_verification_tokens')
      .where('tokenable_id', active.id)
      .firstOrFail()
    assert.equal(proof.email, active.email)
    assert.equal(proof.current_email, active.email)
    assert.isTrue(await account.emailVerification.inspect({ token }))
    assert.equal(
      await account.emailVerification.complete({ token, password: 'NewPassword123' }),
      'verified'
    )
    const verified = await kit.db.from('users').where('id', active.id).firstOrFail()
    assert.isNotNull(verified.email_verified_at)
    assert.isNull(verified.unverified_email)
    assert.isTrue(await kit.hash.verify(verified.password, 'NewPassword123'))
  })

  test('issues for an unclaimed account even when a legacy audit timestamp exists', async ({
    assert,
  }) => {
    const inactive = await insertUser(kit, { email: 'bruce.wayne@example.test', verified: false })
    await kit.db
      .from('users')
      .where('id', inactive.id)
      .update({ email_verified_at: dbTime(kit) })
    const { account, recorder } = service()
    assert.equal(await account.emailVerification.send({ userId: inactive.id }), 'sent')
    assert.lengthOf(recorder.calls, 1)
    assert.lengthOf(await kit.db.from('email_verification_tokens'), 1)
  })

  test('interprets numeric verification expiry as seconds when issuing a proof', async ({
    assert,
  }) => {
    const id = await createUser()
    const secondUser = await insertUser(kit, { verified: false, email: 'second@example.test' })
    const secondId = secondUser.id
    const { account, recorder } = service({ expiresIn: { emailVerification: 1200 } })
    const issuedAt = Date.now()
    assert.equal(await account.emailVerification.send({ userId: id }), 'sent')
    const token = tokenFrom(recorder.calls[0].args[1])
    await account.emailVerification.send({ userId: secondId })
    const secondToken = tokenFrom(recorder.calls[1].args[1])

    const proof = await kit.db.from('email_verification_tokens').where('tokenable_id', id).first()
    const secondProof = await kit.db
      .from('email_verification_tokens')
      .where('tokenable_id', secondId)
      .first()
    assert.equal(proof.hash.length, 64)
    assert.approximately(new Date(proof.expires_at).valueOf() - issuedAt, 1200_000, 2000)
    assert.isString(token)
    timeTravel(new Date(new Date(proof.expires_at).valueOf() - 1000))
    assert.equal(
      await account.emailVerification.complete({ token, password: 'NewPassword123' }),
      'verified'
    )
    timeTravel(new Date(new Date(secondProof.expires_at).valueOf() + 1))
    await assert.rejects(
      () => account.emailVerification.complete({ token: secondToken, password: 'NewPassword123' }),
      E_ACCOUNT_KIT_INVALID_TOKEN
    )
  })

  test('resend within one minute preserves the proof and acknowledgement', async ({ assert }) => {
    const id = await createUser()
    const { account, recorder } = service()
    assert.equal(await account.emailVerification.send({ userId: id }), 'sent')
    const oldToken = tokenFrom(recorder.calls[0].args[1])
    assert.equal(await account.emailVerification.send({ userId: id }), 'sent')
    assert.lengthOf(recorder.calls, 1)
    const proof = await kit.db.from('email_verification_tokens').first()
    assert.equal(proof.hash, hashToken(oldToken))
    assert.equal(
      await account.emailVerification.complete({ token: oldToken, password: 'NewPassword123' }),
      'verified'
    )
  })

  test('suppressed resends still consume the request throttle', async ({ assert }) => {
    const id = await createUser()
    const { account, recorder } = service({ throttle: { requests: 2, duration: '15m' } })
    assert.equal(await account.emailVerification.send({ userId: id }), 'sent')
    const token = tokenFrom(recorder.calls[0].args[1])
    assert.equal(await account.emailVerification.send({ userId: id }), 'sent')
    await assert.rejects(
      () => account.emailVerification.send({ userId: id }),
      E_ACCOUNT_KIT_THROTTLED
    )
    assert.lengthOf(recorder.calls, 1)
    assert.isTrue(await account.emailVerification.inspect({ token }))
  })

  test('resend after one minute rotates the single-use proof', async ({ assert }) => {
    const id = await createUser()
    const { account, recorder } = service()
    await account.emailVerification.send({ userId: id })
    const oldToken = tokenFrom(recorder.calls[0].args[1])
    await kit.db
      .from('email_verification_tokens')
      .where('tokenable_id', id)
      .update({
        created_at: dbTime(kit, DateTime.utc().minus({ minutes: 2 })),
      })
    await account.emailVerification.send({ userId: id })
    assert.lengthOf(recorder.calls, 2)
    assert.isFalse(await account.emailVerification.inspect({ token: oldToken }))
    assert.isTrue(
      await account.emailVerification.inspect({ token: tokenFrom(recorder.calls[1].args[1]) })
    )
  })

  test('an expired activation proof can be reissued inside the suppression window', async ({
    assert,
  }) => {
    const id = await createUser()
    const { account, recorder } = service({ expiresIn: { emailVerification: 1 } })
    await account.emailVerification.send({ userId: id })
    const oldToken = tokenFrom(recorder.calls[0].args[1])
    await kit.db
      .from('email_verification_tokens')
      .where('tokenable_id', id)
      .update({
        expires_at: dbTime(kit, DateTime.utc().minus({ seconds: 1 })),
      })
    assert.equal(await account.emailVerification.send({ userId: id }), 'sent')
    assert.lengthOf(recorder.calls, 2)
    assert.isFalse(await account.emailVerification.inspect({ token: oldToken }))
    assert.isTrue(
      await account.emailVerification.inspect({ token: tokenFrom(recorder.calls[1].args[1]) })
    )
  })

  test('inspection checks current address and leaves live proof untouched', async ({ assert }) => {
    const id = await createUser()
    const { account, recorder } = service()
    await account.emailVerification.send({ userId: id })
    const token = tokenFrom(recorder.calls[0].args[1])
    assert.isTrue(await account.emailVerification.inspect({ token }))
    assert.isTrue(await account.emailVerification.inspect({ token }))
    await kit.db.from('users').where('id', id).update({ email: 'changed@example.test' })
    assert.isFalse(await account.emailVerification.inspect({ token }))
    assert.lengthOf(await kit.db.from('email_verification_tokens'), 1)
  })

  test('delivers activation after a committed cleanup fault', async ({ assert }) => {
    const id = await createUser()
    const recorder = makeNotify()
    const config = defineConfig(
      makeConfig({ users: makeUsersAdapter(kit.db, kit.hash), notify: recorder.notify })
    )
    const failure = new Error('listener failed after commit')
    const account = accountKit({ ...kit, db: faultAfterCommit(kit.db, failure) }, config)
    await assert.rejects(
      () => account.emailVerification.send({ userId: id }),
      E_ACCOUNT_KIT_POST_COMMIT
    )
    assert.deepEqual(
      recorder.calls.map((call) => call.method),
      ['accountActivationProvision']
    )
    assert.lengthOf(await kit.db.from('email_verification_tokens').where('tokenable_id', id), 1)
  })

  test('missing user rejects and verified user returns without throttling or notification', async ({
    assert,
  }) => {
    const id = await createUser(true)
    const { account, recorder } = service()
    await assert.rejects(
      () => account.emailVerification.send({ userId: 99999 }),
      E_ACCOUNT_KIT_INVALID_INPUT
    )
    for (let index = 0; index < 6; index++)
      assert.equal(await account.emailVerification.send({ userId: id }), 'already_verified')
    assert.lengthOf(recorder.calls, 0)
  })

  test('sixth unverified send is throttled', async ({ assert }) => {
    const id = await createUser()
    const { account, recorder } = service()
    for (let index = 0; index < 5; index++) {
      assert.equal(await account.emailVerification.send({ userId: id }), 'sent')
      await kit.db
        .from('email_verification_tokens')
        .where('tokenable_id', id)
        .update({
          created_at: dbTime(kit, DateTime.utc().minus({ minutes: 2 })),
        })
    }
    try {
      await account.emailVerification.send({ userId: id })
      assert.fail('expected throttle')
    } catch (error) {
      assert.instanceOf(error, E_ACCOUNT_KIT_THROTTLED)
      assert.isAbove((error as InstanceType<typeof E_ACCOUNT_KIT_THROTTLED>).retryAfterSeconds, 0)
    }
    assert.lengthOf(recorder.calls, 5)
  })

  test('notification and URL failures carry their cause', async ({ assert }) => {
    const id = await createUser()
    const recorder = makeNotify()
    recorder.failOn('accountActivationProvision')
    const { account } = service({ notify: recorder.notify })
    try {
      await account.emailVerification.send({ userId: id })
      assert.fail('expected delivery failure')
    } catch (error) {
      assert.instanceOf(error, E_ACCOUNT_KIT_DELIVERY)
      assert.equal(
        (error as InstanceType<typeof E_ACCOUNT_KIT_DELIVERY>).cause instanceof Error,
        true
      )
    }
    // An immediate retry sends a new link rather than reporting the undelivered one as sent.
    recorder.failOn(null)
    assert.equal(await account.emailVerification.send({ userId: id }), 'sent')
    assert.lengthOf(
      recorder.calls.filter(({ method }) => method === 'accountActivationProvision'),
      2
    )
    recorder.failOn('accountActivationProvision')
    await kit.db
      .from('email_verification_tokens')
      .where('tokenable_id', id)
      .update({
        created_at: dbTime(kit, DateTime.utc().minus({ minutes: 2 })),
      })
    const failure = new Error('URL failed')
    const defaults = makeConfig({ users: makeUsersAdapter(kit.db, kit.hash) })
    const { account: brokenUrl } = service({
      urls: {
        ...defaults.urls,
        emailVerification: () => {
          throw failure
        },
      },
    })
    try {
      await brokenUrl.emailVerification.send({ userId: id })
      assert.fail('expected URL failure')
    } catch (error) {
      assert.instanceOf(error, E_ACCOUNT_KIT_DELIVERY)
      assert.equal((error as InstanceType<typeof E_ACCOUNT_KIT_DELIVERY>).cause, failure)
    }
  })
})

test.group('emailVerification.complete', (group) => {
  const kit = useTestApp(group)

  const { createUser, service } = verificationHelpers(kit)

  async function issue() {
    const id = await createUser()
    const { account, recorder } = service()
    await account.emailVerification.send({ userId: id })
    const token = tokenFrom(recorder.calls[0].args[1])
    return { id, account, token }
  }

  test('marks the current email verified and rejects a reused proof', async ({ assert }) => {
    const { id, account, token } = await issue()
    let callbacks = 0
    const withCallback = service({
      onCredentialsChanged: async () => {
        callbacks++
      },
    }).account
    assert.equal(
      await withCallback.emailVerification.complete({ token, password: 'NewPassword123' }),
      'verified'
    )
    const verified = await kit.db.from('users').where('id', id).first()
    assert.isNotNull(verified.email_verified_at)
    await assert.rejects(
      () => account.emailVerification.complete({ token, password: 'NewPassword123' }),
      E_ACCOUNT_KIT_INVALID_TOKEN
    )
    assert.equal(callbacks, 1)
  })

  test('activation invalidates an outstanding password-reset proof', async ({ assert }) => {
    const id = await createUser()
    const { account, recorder } = service()
    await account.emailVerification.send({ userId: id })
    const activationToken = tokenFrom(recorder.calls.at(-1)!.args[1])
    await account.passwordReset.request({ email: 'person@example.test', clientKey: 'reset-client' })
    const resetToken = tokenFrom(recorder.calls.at(-1)!.args[1])
    assert.lengthOf(await kit.db.from('password_reset_tokens').where('tokenable_id', id), 1)
    assert.equal(
      await account.emailVerification.complete({
        token: activationToken,
        password: 'NewPassword123',
      }),
      'verified'
    )
    await assert.rejects(
      () => account.passwordReset.reset({ token: resetToken, password: 'newPassword123' }),
      E_ACCOUNT_KIT_INVALID_TOKEN
    )
    assert.lengthOf(await kit.db.from('password_reset_tokens').where('tokenable_id', id), 0)
  })

  test('completes activation with a verification-only adapter lacking setEmail', async ({
    assert,
  }) => {
    const id = await createUser()
    const users = makeUsersAdapter(kit.db, kit.hash)
    const { account, recorder } = service({
      enabled: ['emailVerification'],
      users: { ...users, setEmail: undefined } as never,
    })
    await account.emailVerification.send({ userId: id })
    const token = tokenFrom(recorder.calls[0].args[1])
    assert.equal(
      await account.emailVerification.complete({ token, password: 'NewPassword123' }),
      'verified'
    )
    const row = await kit.db.from('users').where('id', id).first()
    assert.isNotNull(row.email_verified_at)
    assert.isNull(row.unverified_email)
  })

  test('reports a committed cleanup fault after delivering the completion event once', async ({
    assert,
  }) => {
    const { id, token } = await issue()
    const events: unknown[] = []
    const config = defineConfig(
      makeConfig({
        users: makeUsersAdapter(kit.db, kit.hash),
        onLifecycleNotification: async (event) => {
          events.push(event)
        },
      })
    )
    const account = accountKit(
      { ...kit, db: faultAfterCommit(kit.db, new Error('listener failed after commit')) },
      config
    )
    try {
      await account.emailVerification.complete({ token, password: 'NewPassword123' })
      assert.fail('expected committed cleanup failure')
    } catch (error) {
      assert.instanceOf(error, E_ACCOUNT_KIT_POST_COMMIT)
      assert.isTrue((error as InstanceType<typeof E_ACCOUNT_KIT_POST_COMMIT>).committed)
    }
    const user = await kit.db.from('users').where('id', id).first()
    assert.isNotNull(user.email_verified_at)
    assert.isNull(user.unverified_email)
    assert.lengthOf(await kit.db.from('email_verification_tokens').where('tokenable_id', id), 0)
    assert.deepEqual(
      events.map((event) => (event as { type: string }).type),
      ['verification.completed']
    )
    await assert.rejects(
      () =>
        makeService(kit).account.emailVerification.complete({ token, password: 'NewPassword123' }),
      E_ACCOUNT_KIT_INVALID_TOKEN
    )
  })

  test('rejects an unknown proof', async ({ assert }) => {
    const id = await createUser()
    const { account } = service()
    const wrongPurpose = generateToken()
    await assert.rejects(
      () => account.emailVerification.complete({ token: wrongPurpose, password: 'NewPassword123' }),
      E_ACCOUNT_KIT_INVALID_TOKEN
    )
    const row = await kit.db.from('users').where('id', id).first()
    assert.isNull(row.email_verified_at)
  })

  test('rejects an expired token', async ({ assert }) => {
    const { id, account, token: expired } = await issue()
    timeTravel(new Date(Date.now() + 3_600_001))
    await assert.rejects(
      () => account.emailVerification.complete({ token: expired, password: 'NewPassword123' }),
      E_ACCOUNT_KIT_INVALID_TOKEN
    )
    const row = await kit.db.from('users').where('id', id).first()
    assert.isNull(row.email_verified_at)
  })

  test('rejects malformed and wrong-shaped tokens', async ({ assert }) => {
    const id = await createUser()
    const { account } = service()
    for (const value of [null, 42, '', 'not-encrypted'])
      await assert.rejects(
        () =>
          account.emailVerification.complete({ token: value as never, password: 'NewPassword123' }),
        E_ACCOUNT_KIT_INVALID_TOKEN
      )
    await assert.rejects(
      () =>
        account.emailVerification.complete({ token: 'a'.repeat(43), password: 'NewPassword123' }),
      E_ACCOUNT_KIT_INVALID_TOKEN
    )
    const row = await kit.db.from('users').where('id', id).first()
    assert.isNull(row.email_verified_at)
  })

  test('rejects a prior-email token and a deleted user', async ({ assert }) => {
    const { id, account, token } = await issue()
    await kit.db
      .from('users')
      .where('id', id)
      .update({ email: 'changed@example.test', unverified_email: 'changed@example.test' })
    await assert.rejects(
      () => account.emailVerification.complete({ token, password: 'NewPassword123' }),
      E_ACCOUNT_KIT_INVALID_TOKEN
    )
    const row = await kit.db.from('users').where('id', id).first()
    assert.isNull(row.email_verified_at)
    await kit.db.from('users').where('id', id).delete()
    await assert.rejects(
      () => account.emailVerification.complete({ token, password: 'NewPassword123' }),
      E_ACCOUNT_KIT_INVALID_TOKEN
    )
  })

  test('holds the user lock while checking the current email', async ({ assert }) => {
    const { id, token } = await issue()
    const users = makeUsersAdapter(kit.db, kit.hash)
    let lookupReady!: () => void
    let releaseLookup!: () => void
    const ready = new Promise<void>((resolve) => {
      lookupReady = resolve
    })
    const holdLookup = new Promise<void>((resolve) => {
      releaseLookup = resolve
    })
    const config = defineConfig(
      makeConfig({
        users: {
          ...users,
          async findById(userId, trx) {
            const user = await users.findById(userId, trx)
            lookupReady()
            await holdLookup
            return user
          },
        },
      })
    )
    const account = accountKit(kit, config)
    const verifying = account.emailVerification.complete({ token, password: 'NewPassword123' })
    try {
      await ready
      await assert.rejects(async () => {
        await kit.db.transaction(async (trx) => {
          if (locksRows) {
            await trx.rawQuery('SELECT id FROM users WHERE id = ? FOR UPDATE NOWAIT', [id]).exec()
          } else {
            const prior = await trx.rawQuery('PRAGMA busy_timeout').exec()
            await trx.rawQuery('PRAGMA busy_timeout = 0').exec()
            try {
              await trx.rawQuery('UPDATE users SET id = id WHERE id = ?', [id]).exec()
            } finally {
              await trx.rawQuery(`PRAGMA busy_timeout = ${prior[0].timeout}`).exec()
            }
          }
        })
      }, /lock/i)
    } finally {
      releaseLookup()
      await verifying
    }
    const row = await kit.db.from('users').where('id', id).first()
    assert.isNotNull(row.email_verified_at)
  })

  test('an email change holding the user lock prevents verification of the replacement address', async ({
    assert,
  }) => {
    const { id, account, token } = await issue()
    let releaseChange!: () => void
    let changeReady!: () => void
    const holdChange = new Promise<void>((resolve) => {
      releaseChange = resolve
    })
    const ready = new Promise<void>((resolve) => {
      changeReady = resolve
    })
    const users = makeUsersAdapter(kit.db, kit.hash)
    const changing = transaction(kit.db, async (trx) => {
      await lockRow(trx, 'users', id)
      await users.findById(id, trx)
      await users.setEmail(id, 'changed@example.test', trx)
      await users.setUnverifiedEmail(id, 'changed@example.test', trx)
      changeReady()
      await holdChange
    })
    await ready
    const knex = kit.db.connection().getWriteClient()
    let attempted!: () => void
    const attemptedLock = new Promise<void>((resolve) => {
      attempted = resolve
    })
    const onQuery = (query: { sql: string }) => {
      if (/update account_transaction_lock set version = version|for update/i.test(query.sql))
        attempted()
    }
    knex.on('query', onQuery)
    try {
      const verifying = account.emailVerification.complete({ token, password: 'NewPassword123' })
      await attemptedLock
      releaseChange()
      await changing
      await assert.rejects(() => verifying, E_ACCOUNT_KIT_INVALID_TOKEN)
      const row = await kit.db.from('users').where('id', id).first()
      assert.equal(row.email, 'changed@example.test')
      assert.isNull(row.email_verified_at)
    } finally {
      releaseChange()
      knex.off('query', onQuery)
      await changing
    }
  }).timeout(5000)
})

test.group('emailVerification.complete (confirm-only mode)', (group) => {
  const kit = useTestApp(group)

  test('confirms email, matches invitations, clears pending tokens, preserves password and keeps active session', async ({
    assert,
  }) => {
    const inviter = await insertUser(kit, { email: 'inviter@example.test' })
    const events: unknown[] = []
    let onCredentialsChangedCalls = 0
    const acceptedInvitations: unknown[] = []
    const { account, recorder } = makeService(kit, {
      enabled: ['registration', 'emailVerification', 'invitations', 'passwordReset'],
      registration: { availability: 'open' },
      authentication: { strategy: 'session', guard: 'web' },
      emailVerification: { completionMode: 'confirm-only' },
      authorize: {
        invite: async () => true,
        manageInvitation: async () => true,
        listInvitations: async () => true,
      },
      onInvitationAccepted: async (user, invitation) => {
        acceptedInvitations.push({ userId: user.id, invitationId: invitation.id })
      },
      onCredentialsChanged: async () => {
        onCredentialsChangedCalls++
      },
      onLifecycleNotification: async (event) => {
        events.push(event)
      },
    })

    const invitation = await account.invitations.send({
      actorId: inviter.id,
      email: 'classic@example.test',
      role: 'member',
    })
    const registered = await account.registration.register({
      email: 'classic@example.test',
      password: 'OriginalPassword123',
    })
    const token = tokenFrom(
      recorder.calls.find((call) => call.method === 'accountActivationProvision')!.args[1]
    )

    // Seed a pending password reset token and social state to verify activateClaim clears them.
    await kit.db.table('password_reset_tokens').insert({
      tokenable_id: registered.id,
      email: registered.email,
      hash: hashToken(generateToken(40)),
      expires_at: dbTime(kit, DateTime.utc().plus({ hours: 1 })),
      created_at: dbTime(kit),
    })

    // Establish a limited session before email verification.
    let sessionRevision: string | null = null
    const loginResult = await account.authentication.login(
      { email: registered.email, password: 'OriginalPassword123', clientKey: 'client-1' },
      {
        strategy: 'session',
        name: 'web',
        establish: async (_user, revision) => {
          sessionRevision = revision
          return revision
        },
        terminate: async () => {},
      }
    )
    assert.isFalse(loginResult.account.active)

    // Fail closed if password is supplied in confirm-only mode without consuming the token.
    await assert.rejects(
      () => account.emailVerification.complete({ token, password: 'ShouldBeRejected123' }),
      E_ACCOUNT_KIT_INVALID_INPUT
    )
    assert.isTrue(await account.emailVerification.inspect({ token }))

    // Complete verification without a password.
    assert.equal(await account.emailVerification.complete({ token }), 'verified')

    const updated = await kit.db.from('users').where('id', registered.id).firstOrFail()
    assert.isNotNull(updated.email_verified_at)
    assert.isNull(updated.unverified_email)
    assert.isNull(updated.credentials_changed_at)
    assert.isTrue(await kit.hash.verify(updated.password, 'OriginalPassword123'))
    assert.lengthOf(await kit.db.from('password_reset_tokens'), 0)
    assert.equal(onCredentialsChangedCalls, 0)
    assert.deepEqual(acceptedInvitations, [{ userId: registered.id, invitationId: invitation.id }])
    assert.includeMembers(
      events.map((event) => (event as { type: string }).type),
      ['verification.completed', 'invitation.accepted']
    )

    // Existing limited session immediately passes requireActive without re-authenticating.
    const active = await account.authentication.requireActive({
      userId: registered.id,
      revision: sessionRevision,
    })
    assert.isTrue(active.active)
    assert.equal(active.id, registered.id)

    // Reusing the token is rejected.
    await assert.rejects(
      () => account.emailVerification.complete({ token }),
      E_ACCOUNT_KIT_INVALID_TOKEN
    )
  })

  test('does not call onCredentialsChangedTransaction and rejects invalid or expired tokens', async ({
    assert,
  }) => {
    let txHookCalls = 0
    const { account, recorder } = makeService(kit, {
      enabled: ['registration', 'emailVerification'],
      registration: { availability: 'open' },
      emailVerification: { completionMode: 'confirm-only' },
      expiresIn: { emailVerification: '5m' },
      onCredentialsChangedTransaction: async () => {
        txHookCalls++
      },
    })

    await assert.rejects(
      () => account.emailVerification.complete({ token: 'not-a-valid-token' }),
      E_ACCOUNT_KIT_INVALID_TOKEN
    )

    await account.registration.register({
      email: 'expired@example.test',
      password: 'Password123',
    })
    const expiredToken = tokenFrom(recorder.calls[0].args[1])
    timeTravel(DateTime.utc().plus({ minutes: 6 }).toJSDate())
    await assert.rejects(
      () => account.emailVerification.complete({ token: expiredToken }),
      E_ACCOUNT_KIT_INVALID_TOKEN
    )

    await account.registration.register({
      email: 'fresh@example.test',
      password: 'Password123',
    })
    const freshToken = tokenFrom(recorder.calls[1].args[1])
    assert.equal(await account.emailVerification.complete({ token: freshToken }), 'verified')
    assert.equal(txHookCalls, 0)
  })

  test('refuses to activate a passwordless account or delete pending social identities in confirm-only mode', async ({
    assert,
  }) => {
    const user = await insertUser(kit, {
      email: 'social-pending@example.test',
      password: null,
      verified: false,
    })
    await kit.db.table('social_identities').insert({
      user_id: user.id,
      provider: 'google',
      provider_user_id: 'google-sub-1',
      email: user.email,
      email_verified: false,
      confirmed_at: null,
      created_at: dbTime(kit),
      updated_at: dbTime(kit),
    })

    const { account, recorder } = makeService(kit, {
      enabled: ['emailVerification'],
      emailVerification: { completionMode: 'confirm-only' },
    })
    assert.equal(await account.emailVerification.send({ userId: user.id }), 'sent')
    const token = tokenFrom(recorder.calls[0].args[1])

    const refusal = await account.emailVerification.complete({ token }).catch((error) => error)
    assert.instanceOf(refusal, E_ACCOUNT_KIT_PROVIDER_CONFIRMATION_REQUIRED)
    assert.instanceOf(refusal, E_ACCOUNT_KIT_INVALID_INPUT)
    assert.equal(refusal.code, 'E_ACCOUNT_KIT_INVALID_INPUT')
    assert.equal(refusal.status, 422)

    // Token, unverified state, and pending social identity remain intact after rollback.
    assert.isTrue(await account.emailVerification.inspect({ token }))
    const unchanged = await kit.db.from('users').where('id', user.id).firstOrFail()
    assert.isNull(unchanged.email_verified_at)
    assert.equal(unchanged.unverified_email, user.email)
    assert.lengthOf(await kit.db.from('social_identities').where('user_id', user.id), 1)
  })

  test('preserves access tokens and passes requireActive immediately in confirm-only mode', async ({
    assert,
  }) => {
    const { account, recorder } = makeService(kit, {
      enabled: ['registration', 'emailVerification'],
      registration: { availability: 'open' },
      authentication: { strategy: 'access_tokens', guard: 'api' },
      emailVerification: { completionMode: 'confirm-only' },
    })
    const registered = await account.registration.register({
      email: 'token-classic@example.test',
      password: 'TokenPassword123',
    })
    const verificationToken = tokenFrom(recorder.calls[0].args[1])

    const tokenHash = hashToken(generateToken(40))
    await kit.db.table('auth_access_tokens').insert({
      tokenable_id: registered.id,
      type: 'auth_token',
      name: 'initial',
      hash: tokenHash,
      abilities: '["*"]',
      created_at: dbTime(kit),
      updated_at: dbTime(kit),
    })
    const { id: tokenId } = await kit.db
      .from('auth_access_tokens')
      .where('hash', tokenHash)
      .firstOrFail()

    await assert.rejects(
      () => account.authentication.requireActive({ userId: registered.id, tokenId }),
      E_ACCOUNT_KIT_UNVERIFIED_EMAIL
    )

    assert.equal(await account.emailVerification.complete({ token: verificationToken }), 'verified')

    // Access token row was not revoked and immediately passes requireActive.
    assert.lengthOf(await kit.db.from('auth_access_tokens').where('id', tokenId), 1)
    const active = await account.authentication.requireActive({
      userId: registered.id,
      tokenId,
    })
    assert.isTrue(active.active)
    assert.equal(active.id, registered.id)
  })
})
