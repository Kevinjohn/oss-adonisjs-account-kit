import { test } from '@japa/runner'
import { MigrationRunner } from '@adonisjs/lucid/migration'
import { useTestApp } from './helpers/app.ts'
import { dbTime } from './helpers/db_time.ts'
import { insertUser } from './helpers/fakes.ts'
import { testEngine } from './helpers/dialect.ts'
import { resetSchema } from './helpers/schema.ts'
/** A unique violation, as SQLite, PostgreSQL and MySQL word it. */
const unique = /unique|duplicate/i

test.group('published account kit migrations', (group) => {
  const kit = useTestApp(group)

  /** Column names in table order; Knex lists MySQL columns alphabetically. */
  async function columnNames(table: string): Promise<string[]> {
    if (kit.db.connection().dialect.name !== 'mysql')
      return Object.keys(await kit.db.connection().columnsInfo(table))
    const [rows] = await kit.db.rawQuery(
      'select column_name as name from information_schema.columns where table_schema = database() and table_name = ? order by ordinal_position',
      [table]
    )
    return rows.map((row: { name: string }) => row.name)
  }

  test('creates the package tables and nullable user verification timestamp', async ({
    assert,
  }) => {
    const userColumns = await kit.db.connection().columnsInfo('users')
    assert.isTrue(userColumns.email_verified_at.nullable)
    assert.isTrue(userColumns.credentials_changed_at.nullable)

    const recoveryColumns = await columnNames('password_reset_tokens')
    assert.deepEqual(recoveryColumns, [
      'id',
      'tokenable_id',
      'email',
      'hash',
      'expires_at',
      'created_at',
    ])
    const invitationColumns = await columnNames('account_invitations')
    assert.deepEqual(invitationColumns, [
      'id',
      'email',
      'role',
      'inviter_id',
      'token_hash',
      'expires_at',
      'created_at',
      'updated_at',
      'scope',
    ])
    if (kit.db.connection().dialect.name === 'better-sqlite3') {
      const invitationIndexes = await kit.db
        .rawQuery("PRAGMA index_list('account_invitations')")
        .exec()
      assert.isTrue(
        invitationIndexes.some(
          (index: { name: string }) =>
            index.name === 'account_invitations_created_at_id_expires_at_index'
        )
      )
    }
    const emailChangeColumns = await columnNames('email_verification_tokens')
    assert.deepEqual(emailChangeColumns, [
      'id',
      'tokenable_id',
      'email',
      'current_email',
      'purpose',
      'hash',
      'expires_at',
      'created_at',
    ])
  })

  test('indexes invitation listing in timestamp and id order', async ({ assert }) => {
    if (kit.db.connection().dialect.name !== 'better-sqlite3') return
    const now = new Date().toISOString()
    const rows = Array.from({ length: 1000 }, (_, index) => ({
      email: `person${index}@example.test`,
      role: 'member',
      token_hash: `${index}`.padStart(64, '0'),
      expires_at: index % 2 === 0 ? '2999-01-01T00:00:00.000Z' : '2000-01-01T00:00:00.000Z',
      created_at: new Date(Date.UTC(2026, 0, index + 1)).toISOString(),
      updated_at: now,
    }))
    for (let index = 0; index < rows.length; index += 100) {
      await kit.db.table('account_invitations').insert(rows.slice(index, index + 100))
    }

    const plan = await kit.db
      .rawQuery(
        'EXPLAIN QUERY PLAN SELECT * FROM account_invitations WHERE expires_at > ? ORDER BY created_at ASC, id ASC LIMIT 26',
        [now]
      )
      .exec()
    const details = plan.map((step: { detail: string }) => step.detail).join(' ')

    assert.include(details, 'account_invitations_created_at_id_expires_at_index')
    assert.notInclude(details, 'USE TEMP B-TREE FOR ORDER BY')
  })

  test('enforces unique keys and the configured user deletion rules', async ({ assert }) => {
    const now = dbTime(kit)
    const [firstUser] = await kit.db
      .table('users')
      .insert({ email: 'first@example.test', created_at: now })
      .returning('id')
    const [secondUser] = await kit.db
      .table('users')
      .insert({ email: 'second@example.test', created_at: now })
      .returning('id')
    const firstUserId = typeof firstUser === 'object' ? firstUser.id : firstUser
    const secondUserId = typeof secondUser === 'object' ? secondUser.id : secondUser

    await kit.db.table('password_reset_tokens').insert({
      tokenable_id: firstUserId,
      email: 'first@example.test',
      hash: 'a'.repeat(64),
      expires_at: now,
      created_at: now,
    })
    await kit.db.table('account_invitations').insert({
      email: 'invite@example.test',
      role: 'member',
      inviter_id: firstUserId,
      token_hash: 'b'.repeat(64),
      expires_at: now,
      created_at: now,
      updated_at: now,
    })
    await kit.db.table('email_verification_tokens').insert({
      tokenable_id: firstUserId,
      email: 'next@example.test',
      hash: 'c'.repeat(64),
      expires_at: now,
      created_at: now,
    })

    await assert.rejects(
      () =>
        kit.db.table('password_reset_tokens').insert({
          tokenable_id: firstUserId,
          email: 'first@example.test',
          hash: 'd'.repeat(64),
          expires_at: now,
          created_at: now,
        }),
      unique
    )
    await assert.rejects(
      () =>
        kit.db.table('email_verification_tokens').insert({
          tokenable_id: firstUserId,
          email: 'another@example.test',
          hash: 'e'.repeat(64),
          expires_at: now,
          created_at: now,
        }),
      unique
    )

    await assert.rejects(
      () =>
        kit.db.table('password_reset_tokens').insert({
          tokenable_id: secondUserId,
          email: 'second@example.test',
          hash: 'a'.repeat(64),
          expires_at: now,
          created_at: now,
        }),
      unique
    )
    await assert.rejects(
      () =>
        kit.db.table('account_invitations').insert({
          email: 'invite@example.test',
          role: 'member',
          inviter_id: secondUserId,
          token_hash: 'd'.repeat(64),
          expires_at: now,
          created_at: now,
          updated_at: now,
        }),
      unique
    )
    await assert.rejects(
      () =>
        kit.db.table('account_invitations').insert({
          email: 'another-invite@example.test',
          role: 'member',
          inviter_id: secondUserId,
          token_hash: 'b'.repeat(64),
          expires_at: now,
          created_at: now,
          updated_at: now,
        }),
      unique
    )
    await assert.rejects(
      () =>
        kit.db.table('email_verification_tokens').insert({
          tokenable_id: secondUserId,
          email: 'next@example.test',
          hash: 'c'.repeat(64),
          expires_at: now,
          created_at: now,
        }),
      unique
    )

    await kit.db.from('users').where('id', firstUserId).delete()
    assert.isNull(
      await kit.db.from('password_reset_tokens').where('tokenable_id', firstUserId).first()
    )
    assert.isNull(
      await kit.db.from('email_verification_tokens').where('tokenable_id', firstUserId).first()
    )
    const invitation = await kit.db
      .from('account_invitations')
      .where('email', 'invite@example.test')
      .first()
    assert.isNull(invitation.inviter_id)
  })

  test('social identity relationships enforce subject uniqueness and cascade without credential storage', async ({
    assert,
  }) => {
    const first = await insertUser(kit)
    const second = await insertUser(kit, { email: 'second@example.test' })
    const columns = await kit.db.connection().columnsInfo('social_identities')
    assert.notProperty(columns, 'access_token')
    assert.notProperty(columns, 'refresh_token')
    const row = {
      user_id: first.id,
      provider: 'example',
      provider_user_id: 'subject-1',
      email: 'snapshot@example.test',
      email_verified: true,
      created_at: new Date(),
      updated_at: new Date(),
    }
    await kit.db.table('social_identities').insert(row)
    await assert.rejects(
      () =>
        kit.db
          .table('social_identities')
          .insert({ ...row, provider_user_id: 'orphan', user_id: 999999 }),
      /foreign key/i
    )
    await assert.rejects(
      () => kit.db.table('social_identities').insert({ ...row, user_id: second.id }),
      unique
    )
    await kit.db.from('users').where('id', first.id).delete()
    assert.lengthOf(await kit.db.from('social_identities'), 0)
  })

  test('a refused invitation-scope rollback keeps invitations unique per email and scope', async ({
    assert,
    cleanup,
  }) => {
    cleanup(() => resetSchema(kit))
    const at = dbTime(kit)
    const invitation = (scope: string, tokenHash: string) => ({
      email: 'scoped@example.test',
      scope,
      role: 'member',
      token_hash: tokenHash,
      expires_at: at,
      created_at: at,
      updated_at: at,
    })
    await kit.db
      .table('account_invitations')
      .insert([invitation('team-a', 'scope-a'), invitation('team-b', 'scope-b')])

    // The scope migration runs last, so one step rolls back only it.
    const rollback = new MigrationRunner(kit.db, kit.app, { direction: 'down', step: 1 })
    await rollback.run()
    assert.exists(rollback.error)

    await assert.rejects(
      () => kit.db.table('account_invitations').insert(invitation('team-a', 'scope-a-again')),
      unique
    )
  }).skip(
    testEngine !== 'mysql',
    'MySQL commits each DDL statement, so their order decides what survives'
  )
})
