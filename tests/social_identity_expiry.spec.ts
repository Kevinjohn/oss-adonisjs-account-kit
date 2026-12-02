import { test } from '@japa/runner'
import { useTestApp } from './helpers/app.ts'
import { insertUser, makeService, tokenFrom } from './helpers/fakes.ts'
import { clientChallenge, provider } from './helpers/social_identity.ts'
import { dbTime } from './helpers/db_time.ts'
import { createBarrier } from './helpers/lock_coordination.ts'
import {
  E_ACCOUNT_KIT_INVALID_TOKEN,
  E_ACCOUNT_KIT_SOCIAL_TRANSACTION_INVALID,
} from '../src/errors.ts'
import type { SocialProviderName } from '../src/types.ts'

test.group('social expiry cleanup', (group) => {
  const kit = useTestApp(group)
  test('prunes expired transaction, recent-proof, and handoff rows in bounded batches', async ({
    assert,
  }) => {
    const user = await insertUser(kit)
    const past = dbTime(kit, '2020-01-01T00:00:00.000Z')
    await kit.db.table('social_transactions').insert({
      hash: 'a'.repeat(64),
      provider: 'google',
      intent: 'login',
      client_challenge: clientChallenge,
      expires_at: past,
      created_at: past,
    })
    await kit.db.table('social_sensitive_proofs').insert({
      hash: 'b'.repeat(64),
      user_id: user.id,
      purpose: 'social_link',
      expires_at: past,
      created_at: past,
    })
    await kit.db.table('social_identities').insert({
      user_id: user.id,
      provider: 'google',
      provider_user_id: 'expired-handoff-subject',
      email_verified: false,
      created_at: past,
      updated_at: past,
    })
    const relation = await kit.db.from('social_identities').first()
    await kit.db.table('social_handoff_codes').insert({
      hash: 'c'.repeat(64),
      user_id: user.id,
      social_identity_id: relation.id,
      client_challenge: clientChallenge,
      expires_at: past,
      created_at: past,
    })
    const { account } = makeService(kit)
    const counts = await account.maintenance.prune({ batchSize: 1 })
    assert.equal(counts.socialTransactions, 1)
    assert.equal(counts.socialSensitiveProofs, 1)
    assert.equal(counts.socialHandoffCodes, 1)
    assert.lengthOf(await kit.db.from('social_transactions'), 0)
    assert.lengthOf(await kit.db.from('social_sensitive_proofs'), 0)
    assert.lengthOf(await kit.db.from('social_handoff_codes'), 0)
  })
  test('the original provider can recover an unclaimed account after activation expires', async ({
    assert,
    cleanup,
  }) => {
    const schema = kit.db.connection().schema
    await schema.createTable('activation_memberships', (table) => {
      table.integer('user_id').notNullable()
      table.string('role').notNullable()
    })
    cleanup(() => kit.db.connection().schema.dropTable('activation_memberships'))

    const email = 'owner@example.test'
    const subject = 'Owner-Subject'
    const pending = {
      kind: 'verification_required',
      status: 'new',
      emailVerificationRequired: true,
    }
    const linkRequired = { kind: 'link_required', status: 'link_required' }
    let upstream = provider(subject, email, false)
    const retryReachedProvider = createBarrier('Social retry')
    const releaseRetry = createBarrier('Release social retry')
    const confirmReachedProvider = createBarrier('Social confirmation')
    const releaseConfirm = createBarrier('Release social confirmation')
    const pausedRetry = {}
    const pausedConfirm = {}
    let admissions = 0
    const acceptedInvitations: number[] = []
    const { account, recorder } = makeService(kit, {
      enabled: ['registration', 'socialAuthentication', 'emailVerification', 'invitations'],
      registration: { availability: 'open' },
      authentication: { strategy: 'session', guard: 'web' },
      socialAuthentication: {
        providers: {
          github: {
            ...upstream,
            async resolve(callback) {
              if (callback === pausedRetry) {
                retryReachedProvider.signal()
                await releaseRetry.promise
              }
              if (callback === pausedConfirm) {
                confirmReachedProvider.signal()
                await releaseConfirm.promise
              }
              return upstream.resolve()
            },
          },
          google: provider(subject, email, true),
        },
      },
      onInvitationAccepted: async (user, invitation, trx) => {
        await trx
          .table('activation_memberships')
          .insert({ user_id: user.id, role: invitation.role })
      },
      onLifecycleNotification: async (event) => {
        if (event.type === 'invitation.accepted') acceptedInvitations.push(event.invitationId)
      },
    })
    const actor = await insertUser(kit, { email: 'inviter@example.test' })
    const invitation = await account.invitations.send({ actorId: actor.id, email, role: 'member' })
    const signIn = async (name: SocialProviderName, callback = {}) => {
      const { state } = await account.socialAuthentication.begin({
        provider: name,
        intent: 'login',
        clientChallenge,
      })
      return account.socialAuthentication.callback({
        state,
        callback,
        admit: async () => {
          admissions++
        },
      })
    }
    const activationMail = () =>
      recorder.calls.filter(({ method }) => method === 'accountActivationProvision')
    const beginConfirmation = (verificationToken: string, name: SocialProviderName = 'github') =>
      account.socialAuthentication.beginConfirmation({
        provider: name,
        verificationToken,
        clientChallenge,
      })

    assert.deepEqual(await signIn('github'), pending)
    assert.lengthOf(activationMail(), 1)
    const expiredToken = tokenFrom(activationMail()[0].args[1])
    const staleConfirmation = await beginConfirmation(expiredToken)
    const stored = await kit.db.from('social_identities').firstOrFail()
    const user = await kit.db.from('users').where('email', email).firstOrFail()
    assert.equal(stored.user_id, user.id)
    assert.isNull(stored.confirmed_at)
    assert.isNull(user.password)
    assert.isNull(user.email_verified_at)
    assert.equal(user.unverified_email, email)

    const past = dbTime(kit, '2020-01-01T00:00:00.000Z')
    await kit.db
      .from('email_verification_tokens')
      .where('tokenable_id', user.id)
      .update({ created_at: past, expires_at: past })
    await kit.db.from('social_identities').where('id', stored.id).update({ updated_at: past })
    assert.isFalse(await account.emailVerification.inspect({ token: expiredToken }))
    await assert.rejects(
      () => beginConfirmation(expiredToken),
      E_ACCOUNT_KIT_SOCIAL_TRANSACTION_INVALID
    )

    const retry = signIn('github', pausedRetry)
    retryReachedProvider.observe(retry)
    let dryRun
    let pruned
    try {
      await retryReachedProvider.promise
      dryRun = await account.maintenance.prune({ dryRun: true })
      pruned = await account.maintenance.prune()
      assert.lengthOf(await kit.db.from('email_verification_tokens'), 0)
    } finally {
      releaseRetry.signal()
      await retry
    }
    assert.deepEqual(await retry, pending)
    assert.equal(dryRun.emailVerifications, 1)
    assert.equal(pruned.emailVerifications, 1)
    assert.equal(dryRun.socialIdentities, 0)
    assert.equal(pruned.socialIdentities, 0)
    assert.lengthOf(activationMail(), 2)
    const freshToken = tokenFrom(activationMail()[1].args[1])
    assert.notEqual(freshToken, expiredToken)
    assert.isTrue(await account.emailVerification.inspect({ token: freshToken }))

    await assert.rejects(
      () => account.socialAuthentication.callback({ state: staleConfirmation.state, callback: {} }),
      E_ACCOUNT_KIT_INVALID_TOKEN
    )
    await assert.rejects(
      () => beginConfirmation(freshToken, 'google'),
      E_ACCOUNT_KIT_SOCIAL_TRANSACTION_INVALID
    )
    const freshConfirmation = await beginConfirmation(freshToken)
    for (const otherSubject of ['different-subject', subject.toLowerCase()]) {
      upstream = provider(otherSubject, email, true)
      assert.deepEqual(await signIn('github'), linkRequired)
      await assert.rejects(
        () =>
          account.socialAuthentication.callback({ state: freshConfirmation.state, callback: {} }),
        E_ACCOUNT_KIT_SOCIAL_TRANSACTION_INVALID
      )
    }
    assert.deepEqual(await signIn('google'), linkRequired)
    assert.lengthOf(activationMail(), 2)
    assert.lengthOf(await kit.db.from('social_handoff_codes'), 0)
    assert.lengthOf(await kit.db.from('activation_memberships'), 0)
    assert.lengthOf(await kit.db.from('account_invitations'), 1)
    assert.deepEqual(acceptedInvitations, [])

    upstream = provider(subject, email, false)
    const complete = (callback = {}) =>
      account.socialAuthentication.callback({ state: freshConfirmation.state, callback })
    const confirming = complete(pausedConfirm)
    confirmReachedProvider.observe(confirming)
    try {
      await confirmReachedProvider.promise
      const concurrentPrune = await account.maintenance.prune()
      assert.equal(concurrentPrune.emailVerifications, 0)
      assert.deepEqual(await signIn('github'), pending)
      assert.lengthOf(activationMail(), 2)
      assert.lengthOf(await kit.db.from('social_handoff_codes'), 0)
    } finally {
      releaseConfirm.signal()
      await confirming
    }
    const claimed = await confirming
    assert.equal(claimed.kind, 'handoff')
    if (claimed.kind !== 'handoff') throw new Error('Expected a sign-in handoff after activation')
    assert.equal(claimed.userId, user.id)
    await assert.rejects(complete, E_ACCOUNT_KIT_SOCIAL_TRANSACTION_INVALID)
    assert.isFalse(await account.emailVerification.inspect({ token: freshToken }))
    const identities = await kit.db.from('social_identities')
    assert.lengthOf(identities, 1)
    assert.equal(identities[0].id, stored.id)
    assert.isNotNull(identities[0].confirmed_at)
    assert.lengthOf(await kit.db.from('users').where('email', email), 1)
    const active = await kit.db.from('users').where('id', user.id).firstOrFail()
    assert.isNull(active.unverified_email)
    assert.isNotNull(active.email_verified_at)
    assert.isNull(active.password)
    assert.equal(admissions, 1)
    assert.deepEqual(acceptedInvitations, [invitation.id])
    assert.lengthOf(await kit.db.from('account_invitations'), 0)
    assert.deepEqual(await kit.db.from('activation_memberships').select('user_id', 'role'), [
      { user_id: user.id, role: 'member' },
    ])
  })
})
