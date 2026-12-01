import { test } from '@japa/runner'
import type { UserId } from '../src/types.ts'
import { useTestApp } from './helpers/app.ts'
import { resetSchema } from './helpers/schema.ts'
import { insertUser, makeService, makeUsersAdapter } from './helpers/fakes.ts'
import { dbTime } from './helpers/db_time.ts'

test.group('social provider retirement inventory', (group) => {
  const kit = useTestApp(group)

  test('counts active magic-link accounts and advances past a disappearing last row', async ({
    assert,
  }) => {
    await insertUser(kit, { email: 'diana.prince@example.test', password: null })
    const inactive = await insertUser(kit, {
      email: 'clark.kent@example.test',
      password: null,
      verified: false,
    })
    const deleted = await insertUser(kit, { email: 'bruce.wayne@example.test' })
    const users = makeUsersAdapter(kit.db, kit.hash)
    const cursors: Array<UserId | undefined> = []
    const { account } = makeService(kit, {
      users: {
        ...users,
        async listVisibleIds(after, limit) {
          cursors.push(after)
          const page = kit.db.from('users').select('id').orderBy('id', 'asc').limit(limit)
          if (after !== undefined) page.where('id', '>', after)
          const visible = await page
          return visible.map(({ id }) => id)
        },
        async findById(id) {
          if (id === deleted.id) await kit.db.from('users').where('id', id).delete()
          return users.findById(id)
        },
      },
      authentication: { strategy: 'session', guard: 'web' },
      enabled: ['magicLinkLogin'],
    })

    const retained = await account.authentication.retirementImpact({
      passwordLogin: false,
      magicLinkLogin: true,
      onlyWhenRetiring: true,
    })
    assert.deepEqual(
      { current: retained.currentMagicLinkLogin, affected: retained.affectedAccounts },
      { current: true, affected: 0 }
    )
    assert.equal(retained.inspectedAccounts, 2)
    assert.deepEqual(cursors, [undefined, inactive.id, deleted.id])

    const retired = await account.authentication.retirementImpact({
      passwordLogin: true,
      magicLinkLogin: false,
      onlyWhenRetiring: true,
    })
    assert.equal(retired.inspectedAccounts, 2)
    assert.equal(retired.affectedAccounts, 1)
    assert.deepEqual(cursors, [undefined, inactive.id, deleted.id, undefined, inactive.id])
  })

  test('uses configured user table and string IDs while excluding pending identities', async ({
    assert,
    cleanup,
  }) => {
    await resetSchema(kit, { usersTable: 'account_users', stringUserIds: true })
    // Restore the default schema the group's other tests and hooks expect.
    cleanup(async () => {
      await resetSchema(kit)
      await kit.db.connection().schema.dropTableIfExists('account_users')
    })
    const now = dbTime(kit)
    await kit.db.table('account_users').insert([
      { id: 'acct-google', email: 'google@example.test', password: null, created_at: now },
      { id: 'acct-pending', email: 'pending@example.test', password: null, created_at: now },
      {
        id: 'acct-password',
        email: 'password@example.test',
        password: await kit.hash.make('password123'),
        created_at: now,
      },
    ])
    await kit.db.table('social_identities').insert([
      {
        user_id: 'acct-google',
        provider: 'google',
        provider_user_id: 'g-1',
        email: 'google@example.test',
        email_verified: true,
        confirmed_at: now,
        created_at: now,
        updated_at: now,
      },
      {
        user_id: 'acct-pending',
        provider: 'github',
        provider_user_id: 'gh-pending',
        email: 'pending@example.test',
        email_verified: true,
        confirmed_at: null,
        created_at: now,
        updated_at: now,
      },
    ])
    const { account } = makeService(kit, {
      users: makeUsersAdapter(kit.db, kit.hash, 'account_users'),
      usersTable: 'account_users',
      authentication: { strategy: 'session', guard: 'web' },
      enabled: ['socialAuthentication', 'emailVerification'],
      socialAuthentication: {
        providers: {
          google: {
            authorizationUrl: async () => 'https://provider.example',
            resolve: async () => ({ subject: 'g-1', email: null, emailVerified: false }),
          },
        },
      },
    })
    const impact = await account.authentication.retirementImpact({
      passwordLogin: true,
      providers: ['github'],
    })
    assert.equal(impact.inspectedAccounts, 3)
    assert.equal(impact.affectedAccounts, 1)
    const { account: githubOnly } = makeService(kit, {
      users: makeUsersAdapter(kit.db, kit.hash, 'account_users'),
      usersTable: 'account_users',
      authentication: { strategy: 'session', guard: 'web' },
      enabled: ['socialAuthentication', 'emailVerification'],
      socialAuthentication: {
        providers: {
          github: {
            authorizationUrl: async () => 'https://provider.example',
            resolve: async () => ({ subject: 'gh-1', email: null, emailVerified: false }),
          },
        },
      },
    })
    const disabledGoogle = await githubOnly.authentication.retirementImpact({
      passwordLogin: true,
      providers: [],
    })
    assert.equal(disabledGoogle.affectedAccounts, 0)
    assert.deepEqual(disabledGoogle.currentProviders, ['github'])
    await kit.db.table('account_users').insert({
      id: 'acct-github',
      email: 'github@example.test',
      password: null,
      created_at: now,
    })
    await kit.db.table('social_identities').insert({
      user_id: 'acct-github',
      provider: 'github',
      provider_user_id: 'gh-confirmed',
      email: 'github@example.test',
      email_verified: true,
      confirmed_at: now,
      created_at: now,
      updated_at: now,
    })
    const { account: bothEnabled } = makeService(kit, {
      users: makeUsersAdapter(kit.db, kit.hash, 'account_users'),
      usersTable: 'account_users',
      authentication: { strategy: 'session', guard: 'web' },
      enabled: ['socialAuthentication', 'emailVerification'],
      socialAuthentication: {
        providers: {
          google: {
            authorizationUrl: async () => 'https://provider.example',
            resolve: async () => ({ subject: 'g-1', email: null, emailVerified: false }),
          },
          github: {
            authorizationUrl: async () => 'https://provider.example',
            resolve: async () => ({ subject: 'gh-1', email: null, emailVerified: false }),
          },
        },
      },
    })
    const droppingGithub = await bothEnabled.authentication.retirementImpact({
      passwordLogin: true,
      providers: ['google'],
    })
    assert.deepEqual(droppingGithub.currentProviders, ['google', 'github'])
    assert.equal(droppingGithub.affectedAccounts, 1)
    await kit.db.table('social_identities').insert({
      user_id: 'acct-pending',
      provider: 'unknown',
      provider_user_id: 'subject-1',
      email: 'pending@example.test',
      email_verified: true,
      confirmed_at: now,
      created_at: now,
      updated_at: now,
    })
    await assert.rejects(
      () => account.authentication.retirementImpact({ passwordLogin: true, providers: [] }),
      /Unknown confirmed provider/
    )
  })
})
