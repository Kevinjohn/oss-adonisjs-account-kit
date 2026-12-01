import { test } from '@japa/runner'
import { readIsoTimestamp, readTimestamp } from '../src/timestamps.ts'
import {
  E_ACCOUNT_KIT_EMAIL_ALREADY_REGISTERED,
  E_ACCOUNT_KIT_DELIVERY,
  E_ACCOUNT_KIT_POST_COMMIT,
  isCommittedFailure,
  E_ACCOUNT_KIT_INVALID_INPUT,
} from '../src/errors.ts'
import { useTestApp } from './helpers/app.ts'
import {
  insertUser,
  makeNotify,
  makeService,
  makeUsersAdapter,
  tokenFrom,
} from './helpers/fakes.ts'
import { credentialsFixtures } from './helpers/credentials.ts'
import { resetSchema } from './helpers/schema.ts'
test.group('emailPasswordManagement', (group) => {
  const kit = useTestApp(group)
  const { createUser, service } = credentialsFixtures(kit)

  for (const method of ['updateProfile', 'requestEmailChange'] as const) {
    test(`${method} corrects an inactive email without an authentication revision column`, async ({
      assert,
    }) => {
      const user = await insertUser(kit, { verified: false, password: 'oldPassword123' })
      try {
        await kit.db.connection().schema.alterTable('users', (table) => {
          table.dropColumn('credentials_changed_at')
        })
        const { account, recorder } = makeService(kit, {
          authentication: undefined,
          minRequestMs: 0,
        })
        const actor = { actorId: user.id, currentPassword: 'oldPassword123' }
        if (method === 'updateProfile') {
          const updated = await account.emailPasswordManagement.updateProfile({
            ...actor,
            email: 'corrected@example.test',
          })
          assert.equal(updated.email, 'corrected@example.test')
          assert.isUndefined(updated.revision)
        } else {
          await account.emailPasswordManagement.requestEmailChange({
            ...actor,
            newEmail: 'corrected@example.test',
          })
        }
        const row = await kit.db.from('users').where('id', user.id).first()
        assert.equal(row.email, 'corrected@example.test')
        assert.equal(row.unverified_email, 'corrected@example.test')
        assert.isNull(row.email_verified_at)
        assert.lengthOf(recorder.calls, 1)
        assert.equal(recorder.calls[0].method, 'accountActivationProvision')
        const token = tokenFrom(recorder.calls[0].args[1])
        assert.isTrue(await account.emailVerification.inspect({ token }))
        assert.equal(
          await account.emailVerification.complete({ token, password: 'newPassword123' }),
          'verified'
        )
        const verified = await kit.db.from('users').where('id', user.id).first()
        assert.isNotNull(verified.email_verified_at)
      } finally {
        await resetSchema(kit)
      }
    })
  }

  for (const delivery of ['success', 'delivery_failure', 'observer_failure'] as const) {
    test(`an address correction exposes the kept session revision after ${delivery}`, async ({
      assert,
    }) => {
      const user = await insertUser(kit, { email: 'matt.murdock@example.test', verified: false })
      const email = 'daredevil@example.test'
      const events: string[] = []
      const { account, recorder } = makeService(kit, {
        enabled: ['emailPasswordManagement', 'emailVerification', 'sessionManagement'],
        authentication: { strategy: 'session', guard: 'web' },
        expiresIn: { emailVerification: '2h', emailChange: '10m' },
        onLifecycleNotification: async ({ type }) => void events.push(type),
        onCredentialsChanged: async () => {
          if (delivery === 'observer_failure') throw new Error('Daredevil observer failed')
        },
      })
      let sessionHandle: string | undefined
      await account.authentication.login(
        { email: user.email, password: 'password123', clientKey: 'fixture' },
        {
          strategy: 'session',
          name: 'web',
          establish: async (_userId, _revision, handle) => {
            sessionHandle = handle
          },
          terminate: async () => {},
        }
      )
      assert.isString(sessionHandle)
      const input = {
        actorId: user.id,
        currentPassword: 'password123',
        email,
        keepCurrent: { sessionHandle },
      }
      if (delivery === 'delivery_failure') recorder.failOn('accountActivationProvision')
      const outcome = await account.emailPasswordManagement.updateProfile(input).then(
        (updated) => ({ kind: 'success', updated }) as const,
        (error: unknown) => ({ kind: 'failure', error }) as const
      )
      const row = await kit.db.from('users').where('id', user.id).firstOrFail()
      const expectedRevision = readIsoTimestamp(row.credentials_changed_at)
      assert.isNotNull(expectedRevision)
      if (delivery === 'success') {
        if (outcome.kind !== 'success') throw outcome.error
        assert.equal(outcome.updated.email, email)
        assert.equal(outcome.updated.revision, expectedRevision)
      } else {
        if (outcome.kind !== 'failure' || !isCommittedFailure(outcome.error))
          return assert.fail('Expected a committed correction failure')
        assert.instanceOf(
          outcome.error,
          delivery === 'delivery_failure' ? E_ACCOUNT_KIT_DELIVERY : E_ACCOUNT_KIT_POST_COMMIT
        )
        assert.equal(outcome.error.revision, expectedRevision)
      }
      const current = await account.authentication.current({
        userId: user.id,
        sessionHandle,
        revision: expectedRevision,
      })
      assert.equal(current.email, email)
      const proof = await kit.db
        .from('email_verification_tokens')
        .where('tokenable_id', user.id)
        .firstOrFail()
      const issue = readTimestamp(proof.created_at)!
      const expiry = readTimestamp(proof.expires_at)!
      assert.approximately(
        expiry.diff(issue).as('seconds'),
        delivery === 'delivery_failure' ? 7260 : 7200,
        2
      )
      assert.equal(proof.purpose, 'activation')
      assert.deepEqual(events, ['registration.email_corrected'])
      assert.lengthOf(recorder.calls, 1)
      const initialToken = tokenFrom(recorder.calls[0].args[1])

      recorder.failOn(null)
      const repeated = await account.emailPasswordManagement.updateProfile(input)
      assert.isUndefined(repeated.revision)
      assert.lengthOf(recorder.calls, delivery === 'delivery_failure' ? 2 : 1)
      const afterRetry = await kit.db.from('users').where('id', user.id).firstOrFail()
      assert.equal(readIsoTimestamp(afterRetry.credentials_changed_at), expectedRevision)
      assert.deepEqual(events, ['registration.email_corrected'])
      assert.equal(
        await account.emailVerification.inspect({ token: initialToken }),
        delivery !== 'delivery_failure'
      )
    })
  }

  test('a recent email-change proof cannot suppress issuance after the pending address cleared', async ({
    assert,
  }) => {
    const user = await insertUser(kit, { email: 'diana.prince@example.test' })
    const { account, recorder } = makeService(kit)
    const input = {
      actorId: user.id,
      currentPassword: 'password123',
      email: 'wonder.woman@example.test',
    }
    await account.emailPasswordManagement.updateProfile(input)
    const stale = tokenFrom(recorder.calls[0].args[2])
    await kit.db.from('users').where('id', user.id).update({ unverified_email: null })
    const updated = await account.emailPasswordManagement.updateProfile(input)
    assert.equal(updated.unverifiedEmail, input.email)
    assert.lengthOf(recorder.calls, 2)
    assert.isFalse(await account.emailPasswordManagement.inspectEmailChange({ token: stale }))
  })

  test('profile updates map only configured fields and preserve pending email when omitted', async ({
    assert,
  }) => {
    const user = await createUser()
    const users = makeUsersAdapter(kit.db, kit.hash)
    const received: Array<Record<string, unknown>> = []
    const recorder = makeNotify()
    const account = service({
      notify: recorder.notify,
      users: {
        ...users,
        async updateRegistrationData(_id, data) {
          received.push(data)
        },
      },
      registration: {
        availability: 'closed',
        mapFields: (input) => ({ fullName: (input as { name: string }).name }),
      },
    })
    const updated = await account.emailPasswordManagement.updateProfile({
      actorId: user.id,
      currentPassword: 'oldPassword123',
      registrationData: { name: 'Person', role: 'admin' },
    })
    assert.equal(updated.email, user.email)
    assert.deepEqual(received, [{ fullName: 'Person' }])
    assert.lengthOf(recorder.calls, 0)
    const row = await kit.db.from('users').where('id', user.id).first()
    assert.isNull(row.unverified_email)
    const pending = await account.emailPasswordManagement.updateProfile({
      actorId: user.id,
      currentPassword: 'oldPassword123',
      email: 'new@example.test',
      registrationData: { name: 'Another Person' },
    })
    assert.equal(pending.email, user.email)
    assert.equal(pending.unverifiedEmail, 'new@example.test')
    assert.deepEqual(received, [{ fullName: 'Person' }, { fullName: 'Another Person' }])
    assert.equal(recorder.calls[0].method, 'emailChangeProvision')
    const pendingToken = tokenFrom(recorder.calls[0].args[2])
    const profileOnly = await account.emailPasswordManagement.updateProfile({
      actorId: user.id,
      currentPassword: 'oldPassword123',
      registrationData: { name: 'Third Person' },
    })
    assert.equal(profileOnly.unverifiedEmail, 'new@example.test')
    assert.isTrue(await account.emailPasswordManagement.inspectEmailChange({ token: pendingToken }))
    assert.lengthOf(recorder.calls, 1)
    assert.deepEqual(received.at(-1), { fullName: 'Third Person' })
  })

  test('a later email conflict rolls back a persisted profile field and preserves pending proof', async ({
    assert,
  }) => {
    const user = await createUser()
    await kit.db.connection().schema.alterTable('users', (table) => table.string('display_name'))
    await kit.db.from('users').where('id', user.id).update({ display_name: 'Original' })
    await insertUser(kit, { email: 'taken@example.test' })
    const users = makeUsersAdapter(kit.db, kit.hash)
    let profileWrites = 0
    const recorder = makeNotify()
    const account = service({
      notify: recorder.notify,
      users: {
        ...users,
        async updateRegistrationData(id, data, trx) {
          profileWrites++
          await trx.from('users').where('id', id).update({ display_name: data.displayName })
        },
      },
      registration: {
        availability: 'closed',
        mapFields: (input) => ({ displayName: (input as { name: string }).name }),
      },
    })
    await account.emailPasswordManagement.requestEmailChange({
      actorId: user.id,
      currentPassword: 'oldPassword123',
      newEmail: 'pending@example.test',
    })
    const pendingToken = tokenFrom(recorder.calls[0].args[2])
    const before = await kit.db
      .from('email_verification_tokens')
      .where('tokenable_id', user.id)
      .first()
    await assert.rejects(
      () =>
        account.emailPasswordManagement.updateProfile({
          actorId: user.id,
          currentPassword: 'oldPassword123',
          email: 'taken@example.test',
          registrationData: { name: 'Attempted' },
        }),
      E_ACCOUNT_KIT_EMAIL_ALREADY_REGISTERED
    )
    assert.equal(profileWrites, 1)
    const row = await kit.db.from('users').where('id', user.id).first()
    assert.equal(row.display_name, 'Original')
    assert.equal(row.unverified_email, 'pending@example.test')
    assert.deepEqual(
      await kit.db.from('email_verification_tokens').where('tokenable_id', user.id).first(),
      before
    )
    assert.isTrue(await account.emailPasswordManagement.inspectEmailChange({ token: pendingToken }))
    assert.lengthOf(recorder.calls, 1)
  })

  test('profile field failure rolls back a simultaneous pending-address request', async ({
    assert,
  }) => {
    const user = await createUser()
    const users = makeUsersAdapter(kit.db, kit.hash)
    const account = service({
      users: {
        ...users,
        async updateRegistrationData(_id, _data, trx) {
          await trx.from('users').where('id', user.id).update({ email_verified_at: null })
          throw new Error('profile write failed')
        },
      },
      registration: {
        availability: 'closed',
        mapFields: () => ({ fullName: 'Person' }),
      },
    })
    await assert.rejects(
      () =>
        account.emailPasswordManagement.updateProfile({
          actorId: user.id,
          currentPassword: 'oldPassword123',
          email: 'new@example.test',
          registrationData: { name: 'Person' },
        }),
      /profile write failed/
    )
    const row = await kit.db.from('users').where('id', user.id).first()
    assert.equal(row.email, user.email)
    assert.isNull(row.unverified_email)
    assert.isNotNull(row.email_verified_at)
    assert.lengthOf(await kit.db.from('email_verification_tokens'), 0)
  })

  test('profile writes reject unconfigured and protected fields before adapter writes', async ({
    assert,
  }) => {
    const user = await createUser()
    const users = makeUsersAdapter(kit.db, kit.hash)
    let writes = 0
    const adapter = {
      ...users,
      async updateRegistrationData() {
        writes++
      },
    }
    const account = service({ users: adapter })
    await assert.rejects(
      () =>
        account.emailPasswordManagement.updateProfile({
          actorId: user.id,
          currentPassword: 'oldPassword123',
          registrationData: { role: 'admin' },
        }),
      E_ACCOUNT_KIT_INVALID_INPUT
    )
    const configured = service({
      users: adapter,
      registration: {
        availability: 'closed',
        mapFields: () => ({ role: 'admin' }),
      },
    })
    await assert.rejects(
      () =>
        configured.emailPasswordManagement.updateProfile({
          actorId: user.id,
          currentPassword: 'oldPassword123',
          registrationData: { fullName: 'Person' },
        }),
      E_ACCOUNT_KIT_INVALID_INPUT
    )
    const required = service({
      users: adapter,
      registration: {
        availability: 'closed',
        mapFields: (input) => {
          if (input === undefined) throw new E_ACCOUNT_KIT_INVALID_INPUT('Full name is required')
          return { fullName: (input as { fullName: string }).fullName }
        },
      },
    })
    await assert.rejects(
      () =>
        required.emailPasswordManagement.updateProfile({
          actorId: user.id,
          currentPassword: 'oldPassword123',
          email: 'new@example.test',
          registrationData: undefined,
        }),
      /Full name is required/
    )
    assert.equal(writes, 0)
    assert.lengthOf(await kit.db.from('email_verification_tokens'), 0)
  })
})
