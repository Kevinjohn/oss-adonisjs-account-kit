import { test } from '@japa/runner'
import { bootTestApp } from './helpers/app.ts'
import { resetSchema } from './helpers/schema.ts'
import { locksRows } from './helpers/dialect.ts'
import { insertUser, makeService, makeUsersAdapter } from './helpers/fakes.ts'
import {
  readBackendId,
  startWithBackendId,
  waitForDatabaseLockWait,
} from './helpers/lock_coordination.ts'
import { clientChallenge, provider } from './helpers/social_identity.ts'
import { E_ACCOUNT_KIT_SOCIAL_TRANSACTION_INVALID } from '../src/errors.ts'
import { isUserEmailUniqueViolation } from '../src/db.ts'

test.group('social registration email collisions', () => {
  for (const entry of ['callback', 'continuation', 'verification hook'] as const) {
    test(`${entry}: a duplicate email rolls back signup with the appropriate result`, async ({
      assert,
    }) => {
      const kit = await bootTestApp()
      try {
        await resetSchema(kit)
        const users = makeUsersAdapter(kit.db, kit.hash)
        let insertFailure: unknown
        const duplicate = async (...args: Parameters<typeof users.create>) => {
          try {
            return await users.create(...args)
          } catch (error) {
            insertFailure = error
            throw error
          }
        }
        const { account, config, recorder } = makeService(kit, {
          users: {
            ...users,
            async create(attrs, trx) {
              // Stage the collision after the lookup, using the real users email index.
              const user = await users.create(attrs, trx)
              return entry === 'verification hook' ? user : duplicate(attrs, trx)
            },
            async markEmailVerified(id, verifiedAt, trx) {
              if (entry === 'verification hook') {
                await duplicate(
                  { email: 'duplicate@example.test', unverifiedEmail: null, password: null },
                  trx
                )
              }
              await users.markEmailVerified(id, verifiedAt, trx)
            },
          },
          enabled: ['socialAuthentication', 'emailVerification'],
          registration: {
            availability: 'open',
            ...(entry === 'continuation' ? { mapFields: () => ({}) } : {}),
          },
          authentication: { strategy: 'session', guard: 'web' },
          socialAuthentication: {
            providers: { github: provider('duplicate-subject', 'duplicate@example.test', true) },
          },
        })
        const start = await account.socialAuthentication.begin({
          provider: 'github',
          intent: 'login',
          clientChallenge,
        })
        const runCallback = () =>
          account.socialAuthentication.callback({ state: start.state, callback: {} })
        if (entry === 'verification hook') {
          const error = await runCallback().catch((caught: unknown) => caught)
          assert.instanceOf(error, E_ACCOUNT_KIT_SOCIAL_TRANSACTION_INVALID)
        } else {
          const callback = await runCallback()
          if (entry === 'continuation') {
            if (!('continuation' in callback) || !callback.continuation)
              throw new Error('Missing continuation')
            const result = await account.socialAuthentication.completeRegistration({
              continuation: callback.continuation,
            })
            assert.deepEqual(result, { kind: 'link_required', status: 'link_required' })
          } else {
            assert.deepEqual(callback, { kind: 'link_required', status: 'link_required' })
          }
        }
        assert.isTrue(await isUserEmailUniqueViolation(insertFailure, config, kit.db))
        assert.lengthOf(await kit.db.from('users'), 0)
        assert.lengthOf(await kit.db.from('social_identities'), 0)
        assert.lengthOf(await kit.db.from('social_handoff_codes'), 0)
        assert.lengthOf(recorder.calls, 0)
      } finally {
        await kit.close()
      }
    })
  }

  test('a sign-in waits for the unverified address holder before it consumes its state', async ({
    assert,
  }) => {
    const kit = await bootTestApp()
    try {
      await resetSchema(kit)
      const { account } = makeService(kit, {
        enabled: ['socialAuthentication', 'emailVerification'],
        registration: { availability: 'open' },
        authentication: { strategy: 'session', guard: 'web' },
        socialAuthentication: {
          providers: { github: provider('new-subject', 'holder@example.test', false) },
        },
      })
      const holder = await insertUser(kit, { email: 'holder@example.test' })
      const { state } = await account.socialAuthentication.begin({
        provider: 'github',
        intent: 'login',
        clientChallenge,
      })
      const busy = await kit.db.transaction()
      let signIn: ReturnType<typeof startWithBackendId<unknown>> | undefined
      try {
        await account.users.lock(busy, holder.id)
        signIn = startWithBackendId(kit, () =>
          account.socialAuthentication.callback({ state, callback: {} })
        )
        await waitForDatabaseLockWait(
          kit,
          assert,
          await signIn.backendId,
          await readBackendId(busy)
        )
        const free = await busy.from('social_transactions').forUpdate().noWait()
        assert.lengthOf(free, 1)
        // The holder leaves the address, so the sign-in is a new account after all.
        await busy.from('users').where('id', holder.id).update({ email: 'moved@example.test' })
        await busy.commit()
        assert.propertyVal(await signIn.operation, 'status', 'new')
      } finally {
        if (!busy.isCompleted) await busy.rollback()
        await Promise.allSettled([signIn?.operation])
      }
    } finally {
      await kit.close()
    }
  })
    .tags(['@row-locks'])
    .skip(!locksRows, 'SQLite serializes writers')
    .timeout(10_000)
})
