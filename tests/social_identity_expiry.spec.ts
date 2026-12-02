import { test } from '@japa/runner'
import { useTestApp } from './helpers/app.ts'
import { insertUser, makeService } from './helpers/fakes.ts'
import { clientChallenge } from './helpers/social_identity.ts'
import { dbTime } from './helpers/db_time.ts'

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
  test('prunes abandoned pending identities while keeping confirmed ones and live activation', async ({
    assert,
  }) => {
    const abandoned = await insertUser(kit, { email: 'diana.prince@example.test', verified: false })
    const awaiting = await insertUser(kit, { email: 'bruce.wayne@example.test', verified: false })
    const confirmed = await insertUser(kit, { email: 'clark.kent@example.test' })
    const recent = await insertUser(kit, { email: 'jessica.drew@example.test', verified: false })
    const { account } = makeService(kit)
    await account.emailVerification.send({ userId: awaiting.id })
    const old = dbTime(kit, '2020-01-01T00:00:00.000Z')
    for (const [user, subject, timestamp] of [
      [abandoned, 'wonder-woman', old],
      [awaiting, 'batman', old],
      [confirmed, 'superman', old],
      [recent, 'spider-woman', dbTime(kit, new Date().toISOString())],
    ] as const)
      await kit.db.table('social_identities').insert({
        user_id: user.id,
        provider: 'google',
        provider_user_id: subject,
        email: user.email,
        created_at: timestamp,
        updated_at: timestamp,
        confirmed_at: user.id === confirmed.id ? old : null,
      })

    const dryRun = await account.maintenance.prune({ dryRun: true })
    assert.equal(dryRun.socialIdentities, 1)
    assert.lengthOf(await kit.db.from('social_identities'), 4)
    const pruned = await account.maintenance.prune()
    assert.equal(pruned.socialIdentities, 1)
    const remaining = await kit.db.from('social_identities').select('provider_user_id')
    assert.sameMembers(
      remaining.map((row) => row.provider_user_id),
      ['batman', 'spider-woman', 'superman']
    )
  })
})
