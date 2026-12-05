import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import { DateTime } from 'luxon'
import { test } from '@japa/runner'
import type { Database } from '@adonisjs/lucid/database'
import PruneAccountKit from '../commands/prune.ts'
import { defineConfig } from '../src/config.ts'
import { pruneExpired, pruneExpiredWithScanStatus } from '../src/maintenance.ts'
import { aceKernel } from './helpers/ace_kernel.ts'
import { bootTestApp, useTestApp } from './helpers/app.ts'
import { accessTokenDefaults } from './helpers/access_tokens.ts'
import { insertUser, makeConfig, makeService, makeUsersAdapter } from './helpers/fakes.ts'
import { dbTime } from './helpers/db_time.ts'
import { resetSchema } from './helpers/schema.ts'

test.group('expired-token pruning', (group) => {
  const kit = useTestApp(group)

  test('Ace command reports social cleanup in dry-run and deletion', async ({ assert }) => {
    const user = await insertUser(kit)
    const expired = dbTime(kit, '2020-01-01T00:00:00.000Z')
    await kit.db.table('social_transactions').insert({
      hash: 'a'.repeat(64),
      provider: 'google',
      intent: 'login',
      client_challenge: 'A'.repeat(43),
      expires_at: expired,
      created_at: expired,
    })
    await kit.db.table('social_sensitive_proofs').insert({
      hash: 'b'.repeat(64),
      user_id: user.id,
      purpose: 'social_link',
      expires_at: expired,
      created_at: expired,
    })
    await kit.db.table('social_identities').insert({
      user_id: user.id,
      provider: 'google',
      provider_user_id: 'prune-command-subject',
      email_verified: false,
      created_at: expired,
      updated_at: expired,
    })
    const identity = await kit.db.from('social_identities').firstOrFail()
    await kit.db.table('social_handoff_codes').insert({
      hash: 'c'.repeat(64),
      user_id: user.id,
      social_identity_id: identity.id,
      client_challenge: 'A'.repeat(43),
      expires_at: expired,
      created_at: expired,
    })

    const { kernel } = aceKernel(kit, [PruneAccountKit])
    const output = () => {
      const lines = kernel.ui.logger.getLogs().map((log) => log.message)
      kernel.ui.logger.flushLogs()
      return lines
    }
    const rows = [
      'Table|Rows',
      'recovery|0',
      'invitations|0',
      'emailVerifications|0',
      'socialTransactions|1',
      'socialSensitiveProofs|1',
      'socialHandoffCodes|1',
      'loginLinks|0',
      'sessions|0',
      'socialIdentities|0',
    ]
    await kernel.exec('account-kit:prune', ['--dry-run'])
    assert.deepEqual(output(), ['[ blue(info) ] Expired rows (dry run, nothing deleted)', ...rows])
    for (const table of [
      'social_transactions',
      'social_sensitive_proofs',
      'social_handoff_codes',
    ]) {
      assert.lengthOf(await kit.db.from(table), 1)
    }

    await kernel.exec('account-kit:prune', [])
    assert.deepEqual(output(), ['[ blue(info) ] Pruned rows', ...rows])
    for (const table of [
      'social_transactions',
      'social_sensitive_proofs',
      'social_handoff_codes',
    ]) {
      assert.lengthOf(await kit.db.from(table), 0)
    }
    assert.lengthOf(await kit.db.from('social_identities'), 1)
  })

  test('Ace dry run distinguishes partial scans, unvisited tables and complete zero counts', async ({
    assert,
  }) => {
    const user = await insertUser(kit)
    const expired = dbTime(kit, '2020-01-01T00:00:00.000Z')
    await kit.db.table('password_reset_tokens').insert({
      tokenable_id: user.id,
      email: user.email,
      hash: 'recovery',
      expires_at: expired,
      created_at: expired,
    })
    await kit.db.table('account_invitations').insert(
      [1, 2].map((index) => ({
        email: `invite-${index}@example.test`,
        role: 'member',
        inviter_id: user.id,
        token_hash: `invitation-${index}`,
        expires_at: expired,
        created_at: expired,
        updated_at: expired,
      }))
    )
    const { kernel } = aceKernel(kit, [PruneAccountKit])
    const flags = ['--dry-run', '--batch-size=1']
    const bounded = await kernel.exec('account-kit:prune', [...flags, '--max-batches=1'])
    assert.equal(bounded.exitCode, 0)
    assert.deepEqual(
      kernel.ui.logger.getLogs().map((log) => log.message),
      [
        '[ blue(info) ] Expired rows (dry run, nothing deleted)',
        'Table|Rows',
        'recovery|1',
        'invitations|Not scanned',
        'emailVerifications|Not scanned',
        'socialTransactions|Not scanned',
        'socialSensitiveProofs|Not scanned',
        'socialHandoffCodes|Not scanned',
        'loginLinks|Not scanned',
        'sessions|Not scanned',
        'socialIdentities|0',
      ]
    )
    kernel.ui.logger.flushLogs()

    const partial = await pruneExpiredWithScanStatus(kit.db, {
      dryRun: true,
      batchSize: 1,
      maxBatches: 2,
    })
    assert.deepEqual(partial.scans.slice(0, 3), [
      { key: 'recovery', status: 'complete' },
      { key: 'invitations', status: 'partial' },
      { key: 'emailVerifications', status: 'unvisited' },
    ])

    const complete = await kernel.exec('account-kit:prune', [...flags, '--max-batches=4'])
    assert.equal(complete.exitCode, 0)
    assert.deepEqual(
      kernel.ui.logger.getLogs().map((log) => log.message),
      [
        '[ blue(info) ] Expired rows (dry run, nothing deleted)',
        'Table|Rows',
        'recovery|1',
        'invitations|2',
        'emailVerifications|0',
        'socialTransactions|0',
        'socialSensitiveProofs|0',
        'socialHandoffCodes|0',
        'loginLinks|0',
        'sessions|0',
        'socialIdentities|0',
      ]
    )
    assert.lengthOf(await kit.db.from('account_invitations'), 2)
    assert.lengthOf(await kit.db.from('password_reset_tokens'), 1)
    await kit.db.from('password_reset_tokens').delete()
    const deleted = await pruneExpiredWithScanStatus(kit.db, { batchSize: 1, maxBatches: 2 })
    assert.equal(deleted.counts.invitations, 2)
    assert.deepEqual(deleted.scans[1], { key: 'invitations', status: 'complete' })
  })

  test('dry run, bounded deletion, and repeated runs count only expired rows', async ({
    assert,
  }) => {
    const user = await insertUser(kit)
    const other = await insertUser(kit, { email: 'other@example.test' })
    const expired = dbTime(kit, DateTime.utc().minus({ days: 1 }))
    const live = dbTime(kit, DateTime.utc().plus({ days: 1 }))
    for (const [index, expiresAt] of [expired, live].entries()) {
      await kit.db.table('password_reset_tokens').insert({
        tokenable_id: index === 0 ? user.id : other.id,
        email: index === 0 ? user.email : 'other@example.test',
        hash: `recovery-${index}`,
        expires_at: expiresAt,
        created_at: expired,
      })
      await kit.db.table('account_invitations').insert({
        email: `invite-${index}@example.test`,
        role: 'member',
        inviter_id: user.id,
        token_hash: `invitation-${index}`,
        expires_at: expiresAt,
        created_at: expired,
        updated_at: expired,
      })
      await kit.db.table('email_verification_tokens').insert({
        tokenable_id: index === 0 ? user.id : other.id,
        email: `next-${index}@example.test`,
        hash: `email-${index}`,
        expires_at: expiresAt,
        created_at: expired,
      })
      await kit.db.table('login_link_tokens').insert({
        tokenable_id: index === 0 ? user.id : other.id,
        email: index === 0 ? user.email : 'other@example.test',
        hash: `login-${index}`,
        client_challenge: 'c'.repeat(43),
        expires_at: expiresAt,
        created_at: expired,
      })
    }
    const expected = {
      recovery: 1,
      invitations: 1,
      emailVerifications: 1,
      socialTransactions: 0,
      socialSensitiveProofs: 0,
      socialHandoffCodes: 0,
      loginLinks: 1,
      sessions: 0,
      accessTokens: 0,
      socialIdentities: 0,
    }
    assert.deepEqual(await pruneExpired(kit.db, { batchSize: 1, dryRun: true }), expected)
    assert.lengthOf(await kit.db.from('password_reset_tokens'), 2)
    assert.deepEqual(await pruneExpired(kit.db, { batchSize: 1 }), expected)
    assert.deepEqual(await pruneExpired(kit.db, { batchSize: 1 }), {
      recovery: 0,
      invitations: 0,
      emailVerifications: 0,
      socialTransactions: 0,
      socialSensitiveProofs: 0,
      socialHandoffCodes: 0,
      loginLinks: 0,
      sessions: 0,
      accessTokens: 0,
      socialIdentities: 0,
    })
    assert.lengthOf(await kit.db.from('password_reset_tokens'), 1)
    assert.lengthOf(await kit.db.from('account_invitations'), 1)
    assert.lengthOf(await kit.db.from('email_verification_tokens'), 1)
    assert.lengthOf(await kit.db.from('login_link_tokens'), 1)
  })

  test('rechecks expiry after selection so a refreshed invitation survives', async ({ assert }) => {
    const user = await insertUser(kit)
    const expired = dbTime(kit, DateTime.utc().minus({ days: 1 }))
    const live = dbTime(kit, DateTime.utc().plus({ days: 1 }))
    const [id] = await kit.db
      .table('account_invitations')
      .insert({
        email: 'refreshed@example.test',
        role: 'member',
        inviter_id: user.id,
        token_hash: 'old-hash',
        expires_at: expired,
        created_at: expired,
        updated_at: expired,
      })
      .returning('id')
    const invitationId = typeof id === 'object' ? id.id : id
    let refreshed = false
    const refresh = async () => {
      await kit.db.from('account_invitations').where('id', invitationId).update({
        token_hash: 'new-hash',
        expires_at: live,
        updated_at: live,
      })
      refreshed = true
    }
    // Refresh the invitation between pruning's selection and its delete.
    const db = new Proxy(kit.db, {
      get(target, property) {
        if (property === 'from') {
          return (table: string) => {
            const builder = target.from(table)
            if (table !== 'account_invitations') return builder
            const remove = builder.delete.bind(builder)
            return Object.assign(builder, {
              delete: () => {
                const query = remove()
                return {
                  then: (...args: Parameters<Promise<unknown>['then']>) =>
                    refresh()
                      .then(() => query)
                      .then(...args),
                }
              },
            })
          }
        }
        const value = Reflect.get(target, property, target)
        return typeof value === 'function' ? value.bind(target) : value
      },
    }) as Database
    const result = await pruneExpired(db, { batchSize: 1 })
    assert.isTrue(refreshed)
    assert.equal(result.invitations, 0)
    const row = await kit.db.from('account_invitations').where('id', invitationId).first()
    assert.equal(row.token_hash, 'new-hash')
  })

  test('limits the total work of a run and allows a later run to finish', async ({ assert }) => {
    const user = await insertUser(kit)
    const expired = dbTime(kit, DateTime.utc().minus({ days: 1 }))
    await kit.db.table('account_invitations').insert({
      email: 'pending@example.test',
      role: 'member',
      inviter_id: user.id,
      token_hash: 'pending-hash',
      expires_at: expired,
      created_at: expired,
      updated_at: expired,
    })
    await kit.db.table('email_verification_tokens').insert({
      tokenable_id: user.id,
      email: 'next@example.test',
      hash: 'next-hash',
      expires_at: expired,
      created_at: expired,
    })
    assert.deepEqual(await pruneExpired(kit.db, { batchSize: 1, maxBatches: 1 }), {
      recovery: 0,
      invitations: 1,
      emailVerifications: 0,
      socialTransactions: 0,
      socialSensitiveProofs: 0,
      socialHandoffCodes: 0,
      loginLinks: 0,
      sessions: 0,
      accessTokens: 0,
      socialIdentities: 0,
    })
    assert.deepEqual(await pruneExpired(kit.db, { batchSize: 1, maxBatches: 1 }), {
      recovery: 0,
      invitations: 0,
      emailVerifications: 1,
      socialTransactions: 0,
      socialSensitiveProofs: 0,
      socialHandoffCodes: 0,
      loginLinks: 0,
      sessions: 0,
      accessTokens: 0,
      socialIdentities: 0,
    })
  })

  test('rejects invalid batch sizes before querying', async ({ assert }) => {
    // Any use of this database fails with a different error, so an InvalidArgumentsException proves no query ran.
    const untouched = new Proxy({} as typeof kit.db, {
      get() {
        throw new Error('database used')
      },
    })
    for (const batchSize of [0, -1, 1.5, 1001, Number.NaN])
      await assert.rejects(() => pruneExpired(untouched, { batchSize }), InvalidArgumentsException)
    for (const maxBatches of [0, -1, 1.5, 1001, Number.NaN])
      await assert.rejects(() => pruneExpired(untouched, { maxBatches }), InvalidArgumentsException)
    await assert.rejects(() => pruneExpired(untouched, {}), 'database used')
  })

  test('service maintenance.pruneWithStatus reports partial scans when capped by maxBatches', async ({
    assert,
  }) => {
    const first = await insertUser(kit)
    const second = await insertUser(kit, { email: 'second@example.test' })
    const expired = dbTime(kit, '2020-01-01T00:00:00.000Z')
    await kit.db.table('password_reset_tokens').insert(
      [first, second].map((user, index) => ({
        tokenable_id: user.id,
        email: user.email,
        hash: `recovery-${index}`,
        expires_at: expired,
        created_at: expired,
      }))
    )
    const { account } = makeService(kit)
    const capped = await account.maintenance.pruneWithStatus({ batchSize: 1, maxBatches: 1 })
    assert.equal(capped.counts.recovery, 1)
    assert.deepEqual(capped.scans.slice(0, 2), [
      { key: 'recovery', status: 'partial' },
      { key: 'invitations', status: 'unvisited' },
    ])

    const finished = await account.maintenance.pruneWithStatus({ batchSize: 1, maxBatches: 1 })
    assert.equal(finished.counts.recovery, 1)
    assert.deepEqual(finished.scans[0], { key: 'recovery', status: 'complete' })
  })

  test('prunes only expired auth-issued access tokens of the configured type and lists only live ones', async ({
    assert,
  }) => {
    const user = await insertUser(kit)
    const now = new Date()
    const past = new Date(now.getTime() - 60_000)
    const future = new Date(now.getTime() + 3_600_000)
    const insertToken = async (
      name: string,
      expiresAt: Date | null,
      type: string = accessTokenDefaults.type
    ) => {
      const [row] = await kit.db
        .table('auth_access_tokens')
        .insert({
          tokenable_id: user.id,
          ...accessTokenDefaults,
          type,
          name,
          hash: `hash-${name}`,
          created_at: now,
          updated_at: now,
          last_used_at: null,
          expires_at: expiresAt,
        })
        .returning('id')
      return typeof row === 'object' ? (row as { id: number }).id : (row as number)
    }

    const expiringId = await insertToken('Expiring', future)
    const permanentId = await insertToken('Permanent', null)
    const expiredId = await insertToken('Expired', past)
    const otherTypeId = await insertToken('OtherTypeExpired', past, 'organisation_token')

    const { account } = makeService(kit, {
      enabled: ['sessionManagement'],
      authentication: { strategy: 'access_tokens', guard: 'api' },
    })

    const listed = await account.authentication.sessions.list({
      current: { userId: user.id, tokenId: expiringId },
    })
    assert.deepEqual(
      listed.map(({ id, label }) => [id, label]),
      [
        [permanentId, 'Permanent'],
        [expiringId, 'Expiring'],
      ]
    )

    const dryRun = await account.maintenance.pruneWithStatus({ dryRun: true })
    assert.equal(dryRun.counts.accessTokens, 1)
    assert.deepInclude(dryRun.scans, { key: 'accessTokens', status: 'complete' })
    assert.lengthOf(await kit.db.from('auth_access_tokens'), 4)

    const pruned = await account.maintenance.prune()
    assert.equal(pruned.accessTokens, 1)
    const remaining = await kit.db.from('auth_access_tokens').select('id').orderBy('id', 'asc')
    assert.deepEqual(
      remaining.map((row) => Number(row.id)),
      [expiringId, permanentId, otherTypeId]
    )
    assert.notInclude(
      remaining.map((row) => Number(row.id)),
      expiredId
    )
  })

  test('Ace command prunes expired access tokens when access-token authentication is configured', async ({
    assert,
  }) => {
    const user = await insertUser(kit)
    const past = new Date(Date.now() - 60_000)
    await kit.db.table('auth_access_tokens').insert({
      tokenable_id: user.id,
      ...accessTokenDefaults,
      name: 'Expired',
      hash: 'hash-expired-cmd',
      created_at: past,
      updated_at: past,
      last_used_at: null,
      expires_at: past,
    })

    kit.app.config.set(
      'account_kit',
      defineConfig(
        makeConfig({
          users: makeUsersAdapter(kit.db, kit.hash),
          authentication: { strategy: 'access_tokens', guard: 'api' },
        })
      )
    )
    try {
      const { kernel } = aceKernel(kit, [PruneAccountKit])
      const result = await kernel.exec('account-kit:prune', [])
      assert.equal(result.exitCode, 0)
      assert.include(
        kernel.ui.logger.getLogs().map((log) => log.message),
        'accessTokens|1'
      )
      assert.lengthOf(await kit.db.from('auth_access_tokens'), 0)
    } finally {
      kit.app.config.set('account_kit', undefined)
    }
  })
})

test.group('expired-token pruning on a partial schema', () => {
  test('reports a missing table and prunes the others', async ({ assert }) => {
    const kit = await bootTestApp()
    try {
      await resetSchema(kit)
      const user = await insertUser(kit)
      const expired = dbTime(kit, '2020-01-01T00:00:00.000Z')
      await kit.db.table('password_reset_tokens').insert({
        tokenable_id: user.id,
        email: user.email,
        hash: 'recovery',
        expires_at: expired,
        created_at: expired,
      })
      await kit.db.table('login_link_tokens').insert({
        tokenable_id: user.id,
        email: user.email,
        hash: 'login-link',
        client_challenge: 'c'.repeat(43),
        expires_at: expired,
        created_at: expired,
      })
      await kit.db.connection().schema.dropTable('social_transactions')

      const { kernel } = aceKernel(kit, [PruneAccountKit])
      const result = await kernel.exec('account-kit:prune', [])

      assert.equal(result.exitCode, 0)
      assert.deepEqual(
        kernel.ui.logger.getLogs().map((log) => log.message),
        [
          '[ blue(info) ] Pruned rows',
          'Table|Rows',
          'recovery|1',
          'invitations|0',
          'emailVerifications|0',
          'socialTransactions|Table missing',
          'socialSensitiveProofs|0',
          'socialHandoffCodes|0',
          'loginLinks|1',
          'sessions|0',
          'socialIdentities|0',
        ]
      )
      assert.lengthOf(await kit.db.from('password_reset_tokens'), 0)
      assert.lengthOf(await kit.db.from('login_link_tokens'), 0)
    } finally {
      await kit.close()
    }
  })
})
