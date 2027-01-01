import { inspect } from 'node:util'
import { test } from '@japa/runner'
import { resolveConfig as defineConfig } from '../src/config.ts'
import {
  E_ACCOUNT_KIT_AUTHORIZATION,
  E_ACCOUNT_KIT_INVALID_INPUT,
  E_ACCOUNT_KIT_INVITATION_MANAGEMENT_DENIED,
  E_ACCOUNT_KIT_POST_COMMIT,
  E_ACCOUNT_KIT_THROTTLED,
} from '../src/errors.ts'
import { hashToken } from '../src/tokens.ts'
import type {
  AccountKitConfig,
  Invitation,
  LifecycleNotification,
  ManualInvitationResult,
} from '../src/types.ts'
import type { AccountKit } from '../src/account_kit.ts'
import { useTestApp } from './helpers/app.ts'
import { faultAfterCommit, faultNthCommit } from './helpers/fault_after_commit.ts'
import {
  accountKit,
  allowAll,
  makeConfig,
  makeNotify,
  makeUsersAdapter,
  tokenFrom,
} from './helpers/fakes.ts'
import { invitationHelpers } from './helpers/invitations.ts'

const manual = { deliver: 'manual' } as const

test.group('manual invitation delivery', (group) => {
  const kit = useTestApp(group)
  const { createActor, service, issue } = invitationHelpers(kit)
  const email = 'person@example.test'
  const storedHash = async () => {
    const row = await kit.db.from('account_invitations').where('email', email).first()
    return row?.token_hash as string | undefined
  }

  /** A service whose URL callback records every link it builds. */
  function recordingService(overrides: Partial<AccountKitConfig> = {}) {
    const events: LifecycleNotification[] = []
    const urls: string[] = []
    const defaults = makeConfig({ users: makeUsersAdapter(kit.db, kit.hash) })
    const fixture = service({
      urls: {
        ...defaults.urls,
        invitation: (token) => {
          const url = `https://app.example.test/invitation/${token}`
          urls.push(url)
          return url
        },
      },
      onLifecycleNotification: async (event) => void events.push(event),
      ...overrides,
    })
    return { ...fixture, events, urls }
  }

  test('send and resend return a working link, skip the email and report the lifecycle event', async ({
    assert,
  }) => {
    const actor = await createActor()
    const { account, recorder, events } = recordingService()
    const sent = await account.invitations.send({ actorId: actor.id, email, role: 'user' }, manual)
    assert.deepEqual(Object.keys(sent).sort(), ['invitation', 'url'])
    assert.equal(sent.invitation.email, email)
    assert.equal(await storedHash(), hashToken(tokenFrom(sent.url)))

    const resent = await account.invitations.resend(
      { actorId: actor.id, invitationId: sent.invitation.id },
      manual
    )
    assert.deepEqual(Object.keys(resent).sort(), ['invitation', 'url'])
    assert.equal(resent.invitation.id, sent.invitation.id)
    assert.equal(await storedHash(), hashToken(tokenFrom(resent.url)))
    assert.isNull(await account.invitations.inspect({ token: tokenFrom(sent.url) }))

    assert.lengthOf(recorder.calls, 0)
    assert.deepEqual(
      events.map(({ type }) => type),
      ['invitation.sent', 'invitation.resent']
    )
    const page = await account.invitations.list({ actorId: actor.id })
    const disclosed = JSON.stringify([events, page, sent.invitation, resent.invitation])
    for (const { url } of [sent, resent]) assert.notInclude(disclosed, tokenFrom(url))

    const accepted = await account.invitations.accept({
      token: tokenFrom(resent.url),
      password: 'password123',
    })
    assert.equal(accepted.email, email)
  })

  test('default calls email the link and return the invitation without it', async ({ assert }) => {
    const actor = await createActor()
    const { account, recorder } = recordingService()
    const sent = await account.invitations.send({ actorId: actor.id, email, role: 'user' })
    const resent = await account.invitations.resend({ actorId: actor.id, invitationId: sent.id })
    assert.lengthOf(recorder.calls, 2)
    for (const [index, invitation] of [sent, resent].entries()) {
      assert.notProperty(invitation, 'url')
      assert.notInclude(JSON.stringify(invitation), tokenFrom(recorder.calls[index].args[1]))
    }
  })

  test('a delivery in the input is ignored and any other option is refused before a write', async ({
    assert,
  }) => {
    const actor = await createActor()
    const { account, recorder } = recordingService()
    const sendInput = { actorId: actor.id, email, role: 'user' }
    for (const options of [
      { deliver: 'print' },
      { deliver: 'send' },
      { deliver: true },
      { deliver: undefined },
      {},
      null,
      'manual',
    ])
      await assert.rejects(
        () => account.invitations.send(sendInput, options as never),
        E_ACCOUNT_KIT_INVALID_INPUT
      )
    assert.lengthOf(await kit.db.from('account_invitations'), 0)

    const sent = await account.invitations.send({ ...sendInput, ...manual })
    assert.notProperty(sent, 'url')
    const hash = await storedHash()
    const resendInput = { actorId: actor.id, invitationId: sent.id }
    await assert.rejects(
      () => account.invitations.resend(resendInput, { deliver: 'print' } as never),
      E_ACCOUNT_KIT_INVALID_INPUT
    )
    assert.equal(await storedHash(), hash)
    assert.notProperty(await account.invitations.resend({ ...resendInput, ...manual }), 'url')
    assert.lengthOf(recorder.calls, 2)
  })

  test('manual calls keep the authorisation checks and throttles', async ({ assert }) => {
    const actor = await createActor()
    const { account, recorder } = recordingService({
      invitationThrottle: {
        sendActor: { requests: 1, duration: '1h' },
        resendActor: { requests: 1, duration: '1h' },
      },
    })
    const denied = service({
      authorize: { ...allowAll, invite: async () => false, manageInvitation: async () => false },
    }).account
    await assert.rejects(
      () => denied.invitations.send({ actorId: actor.id, email, role: 'user' }, manual),
      E_ACCOUNT_KIT_AUTHORIZATION
    )
    const { invitation } = await account.invitations.send(
      { actorId: actor.id, email, role: 'user' },
      manual
    )
    await assert.rejects(
      () =>
        account.invitations.send(
          { actorId: actor.id, email: 'second@example.test', role: 'user' },
          manual
        ),
      E_ACCOUNT_KIT_THROTTLED
    )
    const resendInput = { actorId: actor.id, invitationId: invitation.id }
    await assert.rejects(
      () => denied.invitations.resend(resendInput, manual),
      E_ACCOUNT_KIT_INVITATION_MANAGEMENT_DENIED
    )
    await account.invitations.resend(resendInput, manual)
    await assert.rejects(
      () => account.invitations.resend(resendInput, manual),
      E_ACCOUNT_KIT_THROTTLED
    )
    assert.lengthOf(recorder.calls, 0)
  })

  test('a follow-up failure after commit throws without the link, and a resend replaces it', async ({
    assert,
  }) => {
    const actor = await createActor()
    const failure = new Error('lifecycle failed')
    const { account, urls } = recordingService({
      onLifecycleNotification: async () => {
        throw failure
      },
    })
    const assertCommittedWithoutLink = async (run: () => Promise<unknown>, count: number) => {
      const error = await run().then(
        () => assert.fail('expected a committed failure'),
        (caught: unknown) => caught
      )
      assert.instanceOf(error, E_ACCOUNT_KIT_POST_COMMIT)
      assert.strictEqual((error as Error).cause, failure)
      assert.lengthOf(urls, count)
      const token = tokenFrom(urls.at(-1))
      assert.equal(await storedHash(), hashToken(token), 'the write committed')
      assert.notInclude(inspect(error, { depth: null, showHidden: true }), token)
    }
    await assertCommittedWithoutLink(
      () => account.invitations.send({ actorId: actor.id, email, role: 'user' }, manual),
      1
    )
    const { id: invitationId } = await kit.db
      .from('account_invitations')
      .where('email', email)
      .firstOrFail()
    await assertCommittedWithoutLink(
      () => account.invitations.resend({ actorId: actor.id, invitationId }, manual),
      2
    )
    const recovered = await service().account.invitations.resend(
      { actorId: actor.id, invitationId },
      manual
    )
    assert.equal(await storedHash(), hashToken(tokenFrom(recovered.url)))
  })

  test('a committed cleanup fault keeps its error and still reports the lifecycle event', async ({
    assert,
  }) => {
    const actor = await createActor()
    const recorder = makeNotify()
    const failure = new Error('listener failed after commit')
    const events: string[] = []
    const config = defineConfig(
      makeConfig({
        users: makeUsersAdapter(kit.db, kit.hash),
        notify: recorder.notify,
        onLifecycleNotification: async ({ type }) => void events.push(type),
      })
    )
    const assertFault = async (run: () => Promise<unknown>) => {
      const error = await run().catch((caught: unknown) => caught)
      assert.instanceOf(error, E_ACCOUNT_KIT_POST_COMMIT)
      assert.strictEqual((error as Error).cause, failure)
    }
    const sending = accountKit({ ...kit, db: faultAfterCommit(kit.db, failure) }, config)
    await assertFault(() =>
      sending.invitations.send({ actorId: actor.id, email, role: 'user' }, manual)
    )
    const { id: invitationId } = await kit.db
      .from('account_invitations')
      .where('email', email)
      .firstOrFail()
    // Resend runs a preflight transaction first; the rotation is the second one.
    const resending = accountKit({ ...kit, db: faultNthCommit(kit.db, failure, 1) }, config)
    await assertFault(() =>
      resending.invitations.resend({ actorId: actor.id, invitationId }, manual)
    )
    assert.deepEqual(events, ['invitation.sent', 'invitation.resent'])
    assert.lengthOf(recorder.calls, 0)
  })

  test('a failing URL callback leaves no invitation and keeps the current link', async ({
    assert,
  }) => {
    const actor = await createActor()
    const defaults = makeConfig({ users: makeUsersAdapter(kit.db, kit.hash) })
    const failure = new Error('url failed')
    const broken = service({
      urls: {
        ...defaults.urls,
        invitation: () => {
          throw failure
        },
      },
    }).account
    const failed = await broken.invitations
      .send({ actorId: actor.id, email, role: 'user' }, manual)
      .catch((caught: unknown) => caught)
    assert.strictEqual(failed, failure)
    assert.isUndefined(await storedHash())

    const { account, recorder } = service()
    const { invitation, token } = await issue(account, recorder, actor.id, email)
    await assert.rejects(
      () => broken.invitations.resend({ actorId: actor.id, invitationId: invitation.id }, manual),
      /url failed/
    )
    assert.equal(await storedHash(), hashToken(token))
  })

  test('the delivery option selects the return type', ({ expectTypeOf }) => {
    const call = (account: AccountKit) => ({
      sent: account.invitations.send({ actorId: 1, email, role: 'user' }),
      manual: account.invitations.send({ actorId: 1, email, role: 'user' }, manual),
      resent: account.invitations.resend({ actorId: 1, invitationId: 1 }),
      manualResend: account.invitations.resend({ actorId: 1, invitationId: 1 }, manual),
    })
    type Results = ReturnType<typeof call>
    expectTypeOf<Results['sent']>().toEqualTypeOf<Promise<Invitation>>()
    expectTypeOf<Results['resent']>().toEqualTypeOf<Promise<Invitation>>()
    expectTypeOf<Results['manual']>().toEqualTypeOf<Promise<ManualInvitationResult>>()
    expectTypeOf<Results['manualResend']>().toEqualTypeOf<Promise<ManualInvitationResult>>()
  })
})
