import { DateTime, Settings } from 'luxon'
import { test } from '@japa/runner'
import { AccountKit } from '../src/account_kit.ts'
import { resolveConfig as defineConfig } from '../src/config.ts'
import {
  E_ACCOUNT_KIT_AUTHORIZATION,
  E_ACCOUNT_KIT_EMAIL_ALREADY_REGISTERED,
  E_ACCOUNT_KIT_DELIVERY,
  E_ACCOUNT_KIT_INVALID_INPUT,
  E_ACCOUNT_KIT_INVITATION_NOT_FOUND,
  E_ACCOUNT_KIT_INVALID_TOKEN,
  E_ACCOUNT_KIT_POST_COMMIT,
} from '../src/errors.ts'
import { hashToken } from '../src/tokens.ts'
import { transaction } from '../src/db.ts'
import { useTestApp } from './helpers/app.ts'
import { invitationHelpers } from './helpers/invitations.ts'
import {
  accountKit,
  allowAll,
  insertUser,
  makeConfig,
  makeNotify,
  makeUsersAdapter,
  tokenFrom,
} from './helpers/fakes.ts'
import { faultNthCommit } from './helpers/fault_after_commit.ts'
import { lockNotAvailableCode, locksRows } from './helpers/dialect.ts'

test.group('invitations.resend', (group) => {
  const kit = useTestApp(group)

  const { createActor, service, issue } = invitationHelpers(kit)

  test('resend rotates the token after commit, preserves invitation identity, and the new link works', async ({
    assert,
  }) => {
    const actor = await createActor()
    const recorder = makeNotify()
    let visibleAtNotification = false
    const { account } = service({
      notify: {
        ...recorder.notify,
        invitationProvision: async (invitation, url) => {
          if (recorder.calls.length === 1) {
            const raw = tokenFrom(url)
            const committed = await kit.db
              .from('account_invitations')
              .where('id', invitation.id)
              .first()
            visibleAtNotification = committed?.token_hash === hashToken(raw)
          }
          await recorder.notify.invitationProvision(invitation, url)
        },
      },
    })
    const { invitation: original, token: oldToken } = await issue(account, recorder, actor.id)
    const resent = await account.invitations.resend({
      actorId: actor.id,
      invitationId: original.id,
    })
    assert.equal(resent.id, original.id)
    assert.equal(resent.email, original.email)
    assert.equal(resent.role, original.role)
    assert.equal(resent.inviterId, original.inviterId)
    assert.equal(resent.createdAt.toISO(), original.createdAt.toISO())
    assert.isTrue(visibleAtNotification)
    assert.lengthOf(recorder.calls, 2)
    const newToken = tokenFrom(recorder.calls[1].args[1])
    assert.notEqual(newToken, oldToken)
    const row = await kit.db.from('account_invitations').where('id', original.id).first()
    assert.equal(row.token_hash, hashToken(newToken))
    assert.isFalse(Object.values(row).includes(newToken))
    assert.isNull(await account.invitations.inspect({ token: oldToken }))
    assert.deepEqual(await account.invitations.inspect({ token: newToken }), {
      email: original.email,
      role: original.role,
      scope: null,
    })
    await assert.rejects(
      () => account.invitations.accept({ token: oldToken, password: 'password123' }),
      E_ACCOUNT_KIT_INVALID_TOKEN
    )
    const accepted = await account.invitations.accept({ token: newToken, password: 'password123' })
    assert.equal(accepted.email, original.email)
  })

  test('resend refuses a registered recipient before charging either resend limit', async ({
    assert,
  }) => {
    const actor = await createActor('bruce.wayne@example.test')
    const { config, recorder } = service()
    const charged: string[] = []
    const account = new AccountKit({
      config,
      db: kit.db,
      limiter: {
        use: () => ({ consume: async (key: string) => void charged.push(key) }),
      } as unknown as typeof kit.limiter,
    })
    const { invitation } = await issue(account, recorder, actor.id, 'diana.prince@example.test')
    charged.length = 0
    await insertUser(kit, { email: invitation.email })
    await assert.rejects(
      () => account.invitations.resend({ actorId: actor.id, invitationId: invitation.id }),
      E_ACCOUNT_KIT_EMAIL_ALREADY_REGISTERED
    )
    assert.isEmpty(charged)
    assert.lengthOf(recorder.calls, 1)
  })

  test('resend rejects accepted or missing ids', async ({ assert }) => {
    const actor = await createActor('bruce.wayne@example.test')
    const { account, recorder } = service()
    const { invitation, token } = await issue(
      account,
      recorder,
      actor.id,
      'diana.prince@example.test'
    )
    await account.invitations.accept({ token, password: 'password123' })
    for (const invitationId of [invitation.id, 99999])
      await assert.rejects(
        () => account.invitations.resend({ actorId: actor.id, invitationId }),
        E_ACCOUNT_KIT_INVITATION_NOT_FOUND
      )
  })

  for (const action of ['resend', 'revoke'] as const) {
    test(`${action} refuses expiry at the locked read and after authorisation`, async ({
      assert,
      cleanup,
    }) => {
      const previousNow = Settings.now
      let now = DateTime.utc().startOf('second')
      Settings.now = () => now.toMillis()
      cleanup(() => {
        Settings.now = previousNow
      })
      const expiry = now.plus({ minutes: 1 })
      const events: string[] = []
      const actor = await createActor('bruce.wayne@example.test')
      let policyChecks = 0
      const { account, recorder } = service({
        expiresIn: { invitation: '1m' },
        authorize: {
          ...allowAll,
          manageInvitation: async () => {
            policyChecks++
            if (action === 'revoke' || policyChecks === 2) now = expiry
            return true
          },
        },
        onLifecycleNotification: async ({ type }) => void events.push(type),
      })
      const { invitation } = await issue(account, recorder, actor.id, 'diana.prince@example.test')
      assert.equal(invitation.expiresAt.toMillis(), expiry.toMillis())
      const original = await kit.db.from('account_invitations').where('id', invitation.id).first()
      const mutate = () =>
        account.invitations[action]({ actorId: actor.id, invitationId: invitation.id })

      now = expiry
      await assert.rejects(mutate, E_ACCOUNT_KIT_INVITATION_NOT_FOUND)
      assert.equal(policyChecks, 0)
      now = expiry.minus({ seconds: 1 })
      await assert.rejects(mutate, E_ACCOUNT_KIT_INVITATION_NOT_FOUND)
      assert.equal(policyChecks, action === 'resend' ? 2 : 1)
      assert.deepEqual(
        await kit.db.from('account_invitations').where('id', invitation.id).first(),
        original
      )
      assert.lengthOf(recorder.calls, 1)
      assert.deepEqual(events, ['invitation.sent'])
    })
  }

  test('send and resend return the row they wrote when other invitations exist', async ({
    assert,
  }) => {
    const actor = await createActor()
    const { account, recorder } = service()
    await issue(account, recorder, actor.id, 'earlier@example.test', 'member')
    const { invitation } = await issue(account, recorder, actor.id, 'later@example.test')
    assert.equal(invitation.email, 'later@example.test')
    assert.equal(invitation.role, 'admin')
    const renewed = await account.invitations.resend({
      actorId: actor.id,
      invitationId: invitation.id,
    })
    assert.equal(renewed.id, invitation.id)
    assert.equal(renewed.email, 'later@example.test')
  })

  test('resend requires exact manage and current stored-role grant before any rotation', async ({
    assert,
  }) => {
    const actor = await createActor()
    const { account: sender, recorder } = service()
    const { invitation, token } = await issue(sender, recorder, actor.id)
    const initial = await kit.db.from('account_invitations').where('id', invitation.id).first()
    const managedDenied = service({
      authorize: { ...allowAll, manageInvitation: async () => undefined as never },
    }).account
    await assert.rejects(
      () => managedDenied.invitations.resend({ actorId: actor.id, invitationId: invitation.id }),
      E_ACCOUNT_KIT_AUTHORIZATION
    )
    const roles: string[] = []
    const grantDenied = service({
      authorize: {
        ...allowAll,
        invite: async (_actor, role) => {
          roles.push(role)
          return role === 'user'
        },
      },
    }).account
    await assert.rejects(
      () => grantDenied.invitations.resend({ actorId: actor.id, invitationId: invitation.id }),
      E_ACCOUNT_KIT_AUTHORIZATION
    )
    assert.deepEqual(roles, ['admin'])
    const missingGrant = service({
      authorize: { ...allowAll, invite: async () => undefined as never },
    }).account
    await assert.rejects(
      () => missingGrant.invitations.resend({ actorId: actor.id, invitationId: invitation.id }),
      E_ACCOUNT_KIT_AUTHORIZATION
    )
    await assert.rejects(
      () => sender.invitations.resend({ actorId: 99999, invitationId: invitation.id }),
      E_ACCOUNT_KIT_INVALID_INPUT
    )
    const unchanged = await kit.db.from('account_invitations').where('id', invitation.id).first()
    assert.equal(unchanged.token_hash, initial.token_hash)
    assert.deepEqual(await sender.invitations.inspect({ token }), {
      email: invitation.email,
      role: invitation.role,
      scope: null,
    })
  })

  test('resend reloads actor state after limiter consumption and rejects a deleted actor', async ({
    assert,
  }) => {
    const actor = await createActor()
    const recorder = makeNotify()
    const policyReads: Array<{ email: string; storedEmail: string; hasTrx: boolean }> = []
    const { config } = service({
      notify: recorder.notify,
      authorize: {
        ...allowAll,
        manageInvitation: async (current, _invitation, context) => {
          assert.isDefined(context?.trx)
          const stored = await context!.trx!.from('users').where('id', current.id).first()
          policyReads.push({ email: current.email, storedEmail: stored!.email, hasTrx: true })
          return current.email.endsWith('@example.test') && stored!.email === current.email
        },
        invite: async (current, _role, context) => {
          if (!context?.trx) return current.email.endsWith('@example.test')
          const stored = await context!.trx!.from('users').where('id', current.id).first()
          policyReads.push({ email: current.email, storedEmail: stored!.email, hasTrx: true })
          return current.email.endsWith('@example.test') && stored!.email === current.email
        },
      },
    })
    let armed = false
    let charges = 0
    let mutation: (() => Promise<void>) | undefined
    const limiter = {
      use: (options: { requests: number; duration: string }) => ({
        consume: async (key: string) => {
          await kit.limiter.use(options).consume(key)
          if (armed && ++charges === 2) await mutation?.()
        },
      }),
    }
    const account = new AccountKit({
      config,
      db: kit.db,
      limiter: limiter as never,
    })
    const { invitation, token } = await issue(account, recorder, actor.id)
    const originalRow = await kit.db.from('account_invitations').where('id', invitation.id).first()
    policyReads.length = 0
    mutation = async () => {
      await kit.db.from('users').where('id', actor.id).update({ email: 'demoted@other.test' })
    }
    armed = true
    await assert.rejects(
      () => account.invitations.resend({ actorId: actor.id, invitationId: invitation.id }),
      E_ACCOUNT_KIT_AUTHORIZATION
    )
    armed = false
    assert.deepEqual(
      policyReads.map((read) => read.email),
      [actor.email, actor.email, 'demoted@other.test']
    )
    for (const read of policyReads) {
      assert.isTrue(read.hasTrx)
      assert.equal(read.storedEmail, read.email)
    }
    let unchanged = await kit.db.from('account_invitations').where('id', invitation.id).first()
    assert.equal(unchanged.token_hash, originalRow.token_hash)
    assert.equal(
      new Date(String(unchanged.expires_at)).toISOString(),
      new Date(String(originalRow.expires_at)).toISOString()
    )
    assert.lengthOf(recorder.calls, 1)
    assert.isNotNull(await account.invitations.inspect({ token }))

    const deletedActor = await createActor('deleted-actor@example.test')
    const { invitation: pending } = await issue(
      account,
      recorder,
      deletedActor.id,
      'deleted-actor-pending@example.test'
    )
    const pendingBefore = await kit.db.from('account_invitations').where('id', pending.id).first()
    charges = 0
    mutation = async () => {
      await kit.db.from('users').where('id', deletedActor.id).delete()
    }
    armed = true
    await assert.rejects(
      () => account.invitations.resend({ actorId: deletedActor.id, invitationId: pending.id }),
      E_ACCOUNT_KIT_INVALID_INPUT
    )
    armed = false
    unchanged = await kit.db.from('account_invitations').where('id', pending.id).first()
    assert.equal(unchanged.token_hash, pendingBefore.token_hash)
    assert.equal(
      new Date(String(unchanged.expires_at)).toISOString(),
      new Date(String(pendingBefore.expires_at)).toISOString()
    )
    assert.lengthOf(recorder.calls, 2)
  }).timeout(6000)

  test('delivery and URL failures leave the new token committed', async ({ assert }) => {
    const actor = await createActor()
    const recorder = makeNotify()
    const { account } = service({ notify: recorder.notify })
    const { invitation, token: oldToken } = await issue(account, recorder, actor.id)
    recorder.failOn('invitationProvision')
    try {
      await account.invitations.resend({ actorId: actor.id, invitationId: invitation.id })
      assert.fail('expected delivery failure')
    } catch (error) {
      assert.instanceOf(error, E_ACCOUNT_KIT_DELIVERY)
      assert.instanceOf((error as InstanceType<typeof E_ACCOUNT_KIT_DELIVERY>).cause, Error)
    }
    const newToken = tokenFrom(recorder.calls[1].args[1])
    assert.isNull(await account.invitations.inspect({ token: oldToken }))
    assert.deepEqual(await account.invitations.inspect({ token: newToken }), {
      email: invitation.email,
      role: invitation.role,
      scope: null,
    })
    const urlFailure = new Error('invitation URL failed')
    const defaults = makeConfig({ users: makeUsersAdapter(kit.db, kit.hash) })
    const broken = service({
      urls: {
        ...defaults.urls,
        invitation: () => {
          throw urlFailure
        },
      },
    }).account
    try {
      await broken.invitations.resend({ actorId: actor.id, invitationId: invitation.id })
      assert.fail('expected URL failure')
    } catch (error) {
      assert.instanceOf(error, E_ACCOUNT_KIT_DELIVERY)
      assert.equal((error as InstanceType<typeof E_ACCOUNT_KIT_DELIVERY>).cause, urlFailure)
    }
    assert.isNull(await account.invitations.inspect({ token: newToken }))
    assert.isNotNull(await kit.db.from('account_invitations').where('id', invitation.id).first())
  })

  test('resend delivers the rotated token once after a committed cleanup fault', async ({
    assert,
  }) => {
    const actor = await createActor()
    const recorder = makeNotify()
    const events: string[] = []
    const { account } = service({
      notify: recorder.notify,
      onLifecycleNotification: async (event) => {
        events.push(event.type)
      },
    })
    const { invitation, token: oldToken } = await issue(account, recorder, actor.id)
    events.length = 0
    const failure = new Error('listener failed after commit')
    const config = defineConfig(
      makeConfig({
        users: makeUsersAdapter(kit.db, kit.hash),
        notify: recorder.notify,
        onLifecycleNotification: async (event) => {
          events.push(event.type)
        },
      })
    )
    // Resend runs a preflight transaction first; the rotation is the second one.
    const faulty = accountKit({ ...kit, db: faultNthCommit(kit.db, failure, 1) }, config)
    try {
      await faulty.invitations.resend({ actorId: actor.id, invitationId: invitation.id })
      assert.fail('expected committed failure')
    } catch (error) {
      assert.instanceOf(error, E_ACCOUNT_KIT_POST_COMMIT)
      assert.isTrue((error as InstanceType<typeof E_ACCOUNT_KIT_POST_COMMIT>).committed)
      assert.equal((error as InstanceType<typeof E_ACCOUNT_KIT_POST_COMMIT>).cause, failure)
    }
    assert.deepEqual(
      recorder.calls.map((call) => call.method),
      ['invitationProvision', 'invitationProvision']
    )
    assert.deepEqual(events, ['invitation.resent'])
    const newToken = tokenFrom(recorder.calls[1].args[1])
    assert.isNull(await account.invitations.inspect({ token: oldToken }))
    assert.deepEqual(await account.invitations.inspect({ token: newToken }), {
      email: invitation.email,
      role: invitation.role,
      scope: null,
    })
  })

  test('a held resend lock makes an independent acceptance lose the old token', async ({
    assert,
  }) => {
    const actor = await createActor()
    let manageReady!: () => void
    let releaseManage!: () => void
    const ready = new Promise<void>((resolve) => {
      manageReady = resolve
    })
    const hold = new Promise<void>((resolve) => {
      releaseManage = resolve
    })
    let manageReads = 0
    const { account, recorder } = service({
      authorize: {
        ...allowAll,
        manageInvitation: async () => {
          if (++manageReads === 2) {
            manageReady()
            await hold
          }
          return true
        },
      },
    })
    const { invitation, token } = await issue(account, recorder, actor.id)
    const resending = account.invitations.resend({ actorId: actor.id, invitationId: invitation.id })
    const knex = kit.db.connection().getWriteClient()
    let attempted!: () => void
    const attemptedDelete = new Promise<void>((resolve) => {
      attempted = resolve
    })
    const onQuery = (query: { sql: string }) => {
      if (
        // PostgreSQL consumes with DELETE ... RETURNING; MySQL first locks the row to consume.
        (locksRows &&
          /delete from account_invitations|from `account_invitations` .* for update/i.test(
            query.sql
          )) ||
        (!locksRows && /update account_transaction_lock set version = version/i.test(query.sql))
      )
        attempted()
    }
    try {
      await ready
      // Listen only once resend holds its lock, so its own lock query cannot count as the accept.
      knex.on('query', onQuery)
      const accepting = account.invitations.accept({ token, password: 'password123' })
      void accepting.catch(() => {})
      await attemptedDelete
      releaseManage()
      const rotated = await resending
      await assert.rejects(() => accepting, E_ACCOUNT_KIT_INVALID_TOKEN)
      assert.equal(rotated.id, invitation.id)
      assert.lengthOf(await kit.db.from('users').where('email', invitation.email), 0)
      assert.isNull(await account.invitations.inspect({ token }))
    } finally {
      releaseManage()
      knex.off('query', onQuery)
      await resending.catch(() => {})
    }
  }).timeout(6000)

  if (locksRows) {
    test('holds a PostgreSQL row lock through the permission callback', async ({ assert }) => {
      const actor = await createActor()
      let manageReady!: () => void
      let releaseManage!: () => void
      const ready = new Promise<void>((resolve) => {
        manageReady = resolve
      })
      const hold = new Promise<void>((resolve) => {
        releaseManage = resolve
      })
      let manageReads = 0
      const { account, recorder } = service({
        authorize: {
          ...allowAll,
          manageInvitation: async () => {
            if (++manageReads === 2) {
              manageReady()
              await hold
            }
            return true
          },
        },
      })
      const { invitation } = await issue(account, recorder, actor.id)
      const resending = account.invitations.resend({
        actorId: actor.id,
        invitationId: invitation.id,
      })
      try {
        await ready
        const assertRowLocked = async (
          table: 'users' | 'account_invitations',
          id: number | string
        ) => {
          let conflict: unknown
          try {
            await transaction(kit.db, (trx) =>
              trx.rawQuery(`SELECT id FROM ${table} WHERE id = ? FOR UPDATE NOWAIT`, [id]).exec()
            )
          } catch (error) {
            conflict = error
          }
          assert.equal((conflict as { code?: string } | undefined)?.code, lockNotAvailableCode)
        }
        await assertRowLocked('users', actor.id)
        await assertRowLocked('account_invitations', invitation.id)
      } finally {
        releaseManage()
        await resending
      }
    })
  }
})
