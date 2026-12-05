import { test, timeTravel } from '@japa/runner'
import {
  E_ACCOUNT_KIT_CAPABILITY_DISABLED,
  E_ACCOUNT_KIT_IDENTITY_NOT_CONFIRMED,
  E_ACCOUNT_KIT_NO_PASSWORD,
  E_ACCOUNT_KIT_POST_COMMIT,
  E_ACCOUNT_KIT_SOCIAL_PROOF_INVALID,
  E_ACCOUNT_KIT_THROTTLED,
} from '../src/errors.ts'
import type { AccountKitConfig, AccountUser, Trx } from '../src/types.ts'
import { useTestApp } from './helpers/app.ts'
import { accessTokenDefaults } from './helpers/access_tokens.ts'
import { dbTime } from './helpers/db_time.ts'
import { testEngine } from './helpers/dialect.ts'
import { insertUser, makeService } from './helpers/fakes.ts'
import { issueRecentProof, past, seedAccountRows, soon } from './helpers/account_rows.ts'
import { provider } from './helpers/social_identity.ts'
import { exportedUserColumns } from './helpers/account_export_coverage.ts'

const socialConfig: Partial<AccountKitConfig> = {
  enabled: ['dataExport', 'socialAuthentication', 'emailVerification'],
  registration: { availability: 'open' },
  socialAuthentication: { providers: { github: provider('subject', 'a@github.test', true) } },
  authentication: { strategy: 'session', guard: 'web' },
}

test.group('account data export', (group) => {
  const kit = useTestApp(group)
  const service = (overrides: Partial<AccountKitConfig> = {}) =>
    makeService(kit, { enabled: ['dataExport'], ...overrides })

  test('exports the account, identities, invitations and pending proofs and nothing else', async ({
    assert,
  }) => {
    timeTravel(new Date('2026-11-15T12:00:00Z'))
    const user = await insertUser(kit, { email: 'bruce@example.test' })
    const other = await insertUser(kit, { email: 'clark@example.test' })
    await seedAccountRows(kit, user.id, 'bruce')
    await seedAccountRows(kit, other.id, 'clark')
    await kit.db
      .from('users')
      .where('id', user.id)
      .update({ unverified_email: 'bruce-new@example.test' })
    const { account } = service()
    const document = await account.accountData.export({
      actorId: user.id,
      currentPassword: 'password123',
    })
    assert.match(document.generatedAt, /^\d{4}-\d\d-\d\dT.*Z$/)
    assert.deepEqual(
      { ...document, generatedAt: 'now' },
      {
        format: 'adonisjs-account-kit/export',
        version: 1,
        generatedAt: 'now',
        account: {
          id: user.id,
          email: 'bruce@example.test',
          unverifiedEmail: 'bruce-new@example.test',
          emailVerifiedAt: user.emailVerifiedAt!.toUTC().toISO(),
          hasPassword: true,
          credentialsChangedAt: null,
        },
        socialIdentities: [
          {
            provider: 'github',
            providerUserId: 'subject-bruce',
            email: 'bruce@github.test',
            emailVerified: true,
            name: 'Name bruce',
            nickname: 'nick-bruce',
            avatarUrl: 'https://avatars.test/bruce.png',
            confirmedAt: '2026-01-02T03:04:05.000Z',
            createdAt: '2026-01-01T00:00:00.000Z',
          },
        ],
        invitationsSent: [
          {
            email: 'invitee-bruce@example.test',
            role: 'member',
            scope: null,
            createdAt: '2026-11-01T00:00:00.000Z',
            expiresAt: '2026-12-01T00:00:00.000Z',
          },
        ],
        pending: {
          passwordReset: true,
          emailVerification: false,
          emailChange: 'bruce-new@example.test',
        },
        application: null,
      }
    )
  })

  test('distinguishes invitations to the same address across scopes', async ({ assert }) => {
    timeTravel(new Date('2026-11-15T12:00:00Z'))
    const user = await insertUser(kit)
    await seedAccountRows(kit, user.id, 'a')
    const unscoped = await kit.db
      .from('account_invitations')
      .where('inviter_id', user.id)
      .firstOrFail()
    const { id, ...invitation } = unscoped
    await kit.db.table('account_invitations').insert([
      { ...invitation, scope: 'team-a', token_hash: 'scope-a' },
      { ...invitation, scope: 'team-b', token_hash: 'scope-b' },
    ])

    const document = await service().account.accountData.export({
      actorId: user.id,
      currentPassword: 'password123',
    })
    assert.deepEqual(
      document.invitationsSent.map(({ email, scope }) => ({ email, scope })),
      [null, 'team-a', 'team-b'].map((scope) => ({ email: invitation.email, scope }))
    )
  })

  test('excludes expired invitations and unexpired proofs for obsolete account addresses', async ({
    assert,
  }) => {
    const user = await insertUser(kit, { email: 'clark@example.test' })
    await seedAccountRows(kit, user.id, 'bruce')
    await kit.db
      .from('account_invitations')
      .where('inviter_id', user.id)
      .update({ expires_at: past(kit) })
    const input = { actorId: user.id, currentPassword: 'password123' }
    const { account } = service()
    const obsolete = await account.accountData.export(input)
    assert.isEmpty(obsolete.invitationsSent)
    assert.deepEqual(obsolete.pending, {
      passwordReset: false,
      emailVerification: false,
      emailChange: null,
    })

    await kit.db.from('email_verification_tokens').where('tokenable_id', user.id).update({
      current_email: user.email,
      email: user.email,
      purpose: 'activation',
    })
    const alreadyConfirmed = await account.accountData.export(input)
    assert.isFalse(alreadyConfirmed.pending.emailVerification)
  })

  test('the serialised export contains no stored secret of the account', async ({ assert }) => {
    const user = await insertUser(kit)
    const secrets = await seedAccountRows(kit, user.id, 'a')
    const { account } = service({ authentication: { strategy: 'access_tokens', guard: 'api' } })
    const text = JSON.stringify(
      await account.accountData.export({ actorId: user.id, currentPassword: 'password123' })
    )
    const stored = await kit.db.from('users').where('id', user.id).first()
    for (const secret of [...Object.values(secrets), stored.password])
      assert.notInclude(text, secret)
    assert.notInclude(text, '"meta"')
    assert.notInclude(text, 'hash')
  })

  test('access tokens are listed only for the token strategy', async ({ assert }) => {
    const user = await insertUser(kit)
    await seedAccountRows(kit, user.id, 'a')
    const input = { actorId: user.id, currentPassword: 'password123' }
    const tokens = await service({
      authentication: { strategy: 'access_tokens', guard: 'api' },
    }).account.accountData.export(input)
    assert.lengthOf(tokens.accessTokens!, 1)
    assert.deepInclude(tokens.accessTokens![0], {
      name: 'Laptop a',
      createdAt: '2026-10-01T00:00:00.000Z',
      lastUsedAt: null,
      expiresAt: null,
    })
    const sessions = await service({
      authentication: { strategy: 'session', guard: 'web' },
    }).account.accountData.export(input)
    assert.notProperty(sessions, 'accessTokens')
  })

  test('each column listed as exported fills its export field', async ({ assert }) => {
    timeTravel(new Date('2026-11-15T12:00:00Z'))
    const user = await insertUser(kit, { email: 'bruce@example.test' })
    const other = await insertUser(kit, { email: 'clark@example.test' })
    await seedAccountRows(kit, user.id, 'bruce')
    // The seeded email-change proof is pending only while the account waits for that address.
    await kit.db
      .from('users')
      .where('id', user.id)
      .update({ unverified_email: 'bruce-new@example.test' })
    const { account } = service({
      enabled: ['dataExport', 'sessionManagement'],
      authentication: { strategy: 'session', guard: 'web' },
      throttle: { requests: 20, duration: '1m' },
    })
    const exportOf = () =>
      account.accountData.export({ actorId: user.id, currentPassword: 'password123' })
    const seeded = await exportOf()
    for (const { column, exported } of exportedUserColumns) {
      assert.isTrue(exported(seeded), `${column} fills its field`)
      // Hand the rows to another user: the field must empty, so the entry names the right table.
      const [table, key] = column.split('.')
      await kit.db
        .from(table)
        .where(key, user.id)
        .update({ [key]: other.id })
      assert.isFalse(exported(await exportOf()), `${column} is the source of its field`)
      await kit.db
        .from(table)
        .where(key, other.id)
        .update({ [key]: user.id })
    }
  })

  test('signed-in devices are listed only for the session strategy with sessionManagement', async ({
    assert,
  }) => {
    const user = await insertUser(kit)
    const other = await insertUser(kit, { email: 'other@example.test' })
    for (const [userId, label] of [
      [user.id, 'Laptop'],
      [other.id, 'Other'],
    ] as const)
      await kit.db.table('account_sessions').insert({
        user_id: userId,
        handle_hash: `${label}`.padEnd(64, '0'),
        label,
        created_at: dbTime(kit, '2026-10-01T00:00:00.000Z'),
        last_seen_at: dbTime(kit, '2026-10-02T00:00:00.000Z'),
        expires_at: dbTime(kit, '2026-11-01T00:00:00.000Z'),
      })
    const input = { actorId: user.id, currentPassword: 'password123' }
    const sessions = await service({
      enabled: ['dataExport', 'sessionManagement'],
      authentication: { strategy: 'session', guard: 'web' },
    }).account.accountData.export(input)
    assert.deepEqual(
      sessions.sessions!.map(({ id: _id, ...session }) => session),
      [
        {
          label: 'Laptop',
          createdAt: '2026-10-01T00:00:00.000Z',
          lastSeenAt: '2026-10-02T00:00:00.000Z',
          expiresAt: '2026-11-01T00:00:00.000Z',
        },
      ]
    )
    const unmanaged = await service({
      authentication: { strategy: 'session', guard: 'web' },
    }).account.accountData.export(input)
    assert.notProperty(unmanaged, 'sessions')
    const tokens = await service({
      enabled: ['dataExport', 'sessionManagement'],
      authentication: { strategy: 'access_tokens', guard: 'api' },
    }).account.accountData.export(input)
    assert.notProperty(tokens, 'sessions')
  })

  test('exports the earliest of stored expiry, idle deadline and absolute deadline', async ({
    assert,
  }) => {
    const user = await insertUser(kit, { email: 'diana@example.test' })
    const createdAt = dbTime(kit, '2026-10-01T00:00:00.000Z')
    for (const [label, lastSeenAt, expiresAt] of [
      ['Earlier stored expiry', '2026-10-01T00:00:00.000Z', '2026-10-01T12:00:00.000Z'],
      ['Earlier idle deadline', '2026-10-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z'],
      ['Earlier absolute deadline', '2026-10-07T12:00:00.000Z', '2026-12-01T00:00:00.000Z'],
    ]) {
      await kit.db.table('account_sessions').insert({
        user_id: user.id,
        handle_hash: label.padEnd(64, '0'),
        label,
        created_at: createdAt,
        last_seen_at: dbTime(kit, lastSeenAt),
        expires_at: dbTime(kit, expiresAt),
      })
    }
    const { account } = service({
      enabled: ['dataExport', 'sessionManagement'],
      authentication: { strategy: 'session', guard: 'web' },
      sessionManagement: { idleExpiry: '1d', absoluteExpiry: '7d' },
    })
    const document = await account.accountData.export({
      actorId: user.id,
      currentPassword: 'password123',
    })
    assert.deepEqual(
      document.sessions!.map(({ expiresAt }) => expiresAt),
      ['2026-10-01T12:00:00.000Z', '2026-10-02T00:00:00.000Z', '2026-10-08T00:00:00.000Z']
    )
  })

  test('the credential revision is exported only when login is configured', async ({ assert }) => {
    const user = await insertUser(kit)
    await kit.db
      .from('users')
      .where('id', user.id)
      .update({ credentials_changed_at: dbTime(kit, '2026-10-03T00:00:00.000Z') })
    const input = { actorId: user.id, currentPassword: 'password123' }
    const withLogin = await service({
      authentication: { strategy: 'session', guard: 'web' },
    }).account.accountData.export(input)
    assert.equal(withLogin.account.credentialsChangedAt, '2026-10-03T00:00:00.000Z')
    const withoutLogin = await service({ authentication: undefined }).account.accountData.export(
      input
    )
    assert.isNull(withoutLogin.account.credentialsChangedAt)
  })

  test('reads access-token times stored as epoch milliseconds', async ({ assert }) => {
    // AdonisJS access tokens on SQLite store their timestamps as integer milliseconds.
    const user = await insertUser(kit)
    await kit.db.table('auth_access_tokens').insert({
      tokenable_id: user.id,
      ...accessTokenDefaults,
      name: 'Phone',
      hash: 'not-a-real-hash',
      created_at: Date.UTC(2026, 9, 1),
      last_used_at: Date.UTC(2026, 9, 2),
      expires_at: null,
    })
    const document = await service({
      authentication: { strategy: 'access_tokens', guard: 'api' },
    }).account.accountData.export({ actorId: user.id, currentPassword: 'password123' })
    assert.deepInclude(document.accessTokens![0], {
      name: 'Phone',
      createdAt: '2026-10-01T00:00:00.000Z',
      lastUsedAt: '2026-10-02T00:00:00.000Z',
    })
  }).skip(testEngine !== 'sqlite', 'Only SQLite stores AdonisJS token times as integers')

  test('pending flags follow only unexpired proofs', async ({ assert }) => {
    const user = await insertUser(kit, { verified: false })
    const { account } = service()
    const input = { actorId: user.id, currentPassword: 'password123' }
    const empty = await account.accountData.export(input)
    assert.deepEqual(empty.pending, {
      passwordReset: false,
      emailVerification: false,
      emailChange: null,
    })
    await kit.db.table('email_verification_tokens').insert({
      tokenable_id: user.id,
      email: user.email,
      current_email: user.email,
      purpose: 'activation',
      hash: 'h'.repeat(64),
      expires_at: soon(kit),
      created_at: dbTime(kit, '2026-01-01T00:00:00.000Z'),
    })
    await kit.db.table('password_reset_tokens').insert({
      tokenable_id: user.id,
      email: user.email,
      hash: 'r'.repeat(64),
      expires_at: past(kit),
      created_at: dbTime(kit, '2026-01-01T00:00:00.000Z'),
    })
    const document = await account.accountData.export(input)
    assert.deepEqual(document.pending, {
      passwordReset: false,
      emailVerification: true,
      emailChange: null,
    })
    assert.equal(document.account.unverifiedEmail, user.email)
    assert.isNull(document.account.emailVerifiedAt)
  })

  test('the application section is normalised JSON from inside the transaction', async ({
    assert,
  }) => {
    const user = await insertUser(kit)
    const seen: Array<[AccountUser, boolean]> = []
    const { account } = service({
      exportAccountData: async (actor: AccountUser, trx: Trx) => {
        seen.push([actor, trx.isTransaction])
        const row = await trx.from('users').where('id', actor.id).first()
        return { email: row.email, at: new Date('2026-05-06T07:08:09.000Z'), skip: undefined }
      },
    })
    const document = await account.accountData.export({
      actorId: user.id,
      currentPassword: 'password123',
    })
    assert.deepEqual(document.application, {
      email: 'person@example.test',
      at: '2026-05-06T07:08:09.000Z',
    })
    assert.equal(seen[0][0].id, user.id)
    assert.isTrue(seen[0][1])
  })

  test('an unserialisable application section fails before commit and keeps the proof', async ({
    assert,
  }) => {
    const user = await insertUser(kit, { password: null })
    const circular: Record<string, unknown> = {}
    circular.self = circular
    for (const value of [undefined, BigInt(1), circular, () => 1]) {
      const { account, config } = makeService(kit, {
        ...socialConfig,
        exportAccountData: async () => value,
      })
      const proof = await issueRecentProof(kit, config, user.id, 'account_export')
      await assert.rejects(
        () => account.accountData.export({ actorId: user.id, recentProof: proof }),
        /exportAccountData must return JSON-serialisable data/
      )
      assert.lengthOf(await kit.db.from('social_sensitive_proofs').where('user_id', user.id), 1)
      await kit.db.from('social_sensitive_proofs').delete()
    }
  })

  test('reports a post-commit fault with the complete document', async ({ assert }) => {
    const user = await insertUser(kit)
    const failure = new Error('commit listener failed')
    const { account } = service({
      exportAccountData: async (_user: AccountUser, trx: Trx) => {
        trx.on('commit', () => {
          throw failure
        })
        return { ok: true }
      },
    })
    const fault = await account.accountData
      .export({ actorId: user.id, currentPassword: 'password123' })
      .then(
        () => null,
        (error: unknown) => error
      )
    assert.instanceOf(fault, E_ACCOUNT_KIT_POST_COMMIT)
    if (!(fault instanceof E_ACCOUNT_KIT_POST_COMMIT)) return
    assert.equal(fault.cause, failure)
    assert.equal(fault.outcome?.kind, 'account_export')
    if (fault.outcome?.kind !== 'account_export') return
    assert.deepEqual(fault.outcome.document.application, { ok: true })
    assert.equal(fault.outcome.document.account.id, user.id)
    assert.notInclude(JSON.stringify(fault), user.email)
  })

  test('a password-less account proves itself with a single-use account_export proof', async ({
    assert,
  }) => {
    const user = await insertUser(kit, { password: null })
    const other = await insertUser(kit, { email: 'other@example.test', password: null })
    const { account, config } = makeService(kit, {
      ...socialConfig,
      throttle: { requests: 20, duration: '1m' },
    })
    const exportOf = (recentProof?: string) =>
      account.accountData.export({ actorId: user.id, recentProof })

    await assert.rejects(() => exportOf(), E_ACCOUNT_KIT_IDENTITY_NOT_CONFIRMED)
    const wrongPurpose = await issueRecentProof(kit, config, user.id, 'account_delete')
    await assert.rejects(() => exportOf(wrongPurpose), E_ACCOUNT_KIT_SOCIAL_PROOF_INVALID)
    const theirs = await issueRecentProof(kit, config, other.id, 'account_export')
    await assert.rejects(() => exportOf(theirs), E_ACCOUNT_KIT_SOCIAL_PROOF_INVALID)
    const expired = await issueRecentProof(kit, config, user.id, 'account_export')
    await kit.db.from('social_sensitive_proofs').update({ expires_at: past(kit) })
    await assert.rejects(() => exportOf(expired), E_ACCOUNT_KIT_SOCIAL_PROOF_INVALID)

    const proof = await issueRecentProof(kit, config, user.id, 'account_export')
    const document = await exportOf(proof)
    assert.isFalse(document.account.hasPassword)
    await assert.rejects(() => exportOf(proof), E_ACCOUNT_KIT_SOCIAL_PROOF_INVALID)

    const { account: withoutSocial } = service()
    await assert.rejects(
      () => withoutSocial.accountData.export({ actorId: user.id, recentProof: proof }),
      E_ACCOUNT_KIT_NO_PASSWORD
    )
  })

  test('a wrong password is refused and every attempt counts against the identity budget', async ({
    assert,
  }) => {
    const user = await insertUser(kit)
    const { account } = service({ throttle: { requests: 2, duration: '1m' } })
    await assert.rejects(
      () => account.accountData.export({ actorId: user.id, currentPassword: 'wrong-password' }),
      E_ACCOUNT_KIT_IDENTITY_NOT_CONFIRMED
    )
    await account.accountData.export({ actorId: user.id, currentPassword: 'password123' })
    await assert.rejects(
      () => account.accountData.export({ actorId: user.id, currentPassword: 'password123' }),
      E_ACCOUNT_KIT_THROTTLED
    )
  })

  test('export needs the capability', async ({ assert }) => {
    const user = await insertUser(kit)
    const { account } = makeService(kit)
    await assert.rejects(
      () => account.accountData.export({ actorId: user.id, currentPassword: 'password123' }),
      E_ACCOUNT_KIT_CAPABILITY_DISABLED
    )
  })
})
