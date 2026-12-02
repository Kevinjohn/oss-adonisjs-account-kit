import factory from '@adonisjs/lucid/factories'
import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import User from '#models/user'
import { truncateDatabase } from '#tests/helpers/database'
import { ACCESS_TOKENS_ONLY, isSessionStrategy } from '#tests/helpers/strategy'

test.group('reports route for active accounts', (group) => {
  group.each.setup(truncateDatabase)
  const password = 'OriginalPass123!'
  const users = factory.define(User, () => ({ fullName: 'Reports User', password })).build()

  test('admits active accounts and refuses guests, unclaimed accounts and revoked tokens', async ({
    client,
    assert,
  }) => {
    const guest = await client.visit('reports.index')
    guest.assertStatus(401)

    const now = DateTime.utc()
    for (const { email, unverifiedEmail, emailVerifiedAt, status } of [
      {
        email: 'unclaimed@example.test',
        unverifiedEmail: 'unclaimed@example.test',
        emailVerifiedAt: null,
        status: 403,
      },
      {
        email: 'active-unconfirmed@example.test',
        unverifiedEmail: null,
        emailVerifiedAt: null,
        status: 200,
      },
      {
        email: 'active-confirmed@example.test',
        unverifiedEmail: null,
        emailVerifiedAt: now,
        status: 200,
      },
      {
        email: 'active-pending@example.test',
        unverifiedEmail: 'new-address@example.test',
        emailVerifiedAt: now,
        status: 200,
      },
    ]) {
      const user = await users.merge({ email, unverifiedEmail, emailVerifiedAt }).create()
      const login = await client.visit('auth.access_tokens.store').json({ email, password })
      login.assertStatus(200)
      const { token } = (login.body() as unknown as { data: { token: string } }).data
      const response = await client.visit('reports.index').bearerToken(token)
      assert.equal(response.status(), status, email)
      if (status === 403) {
        const { errors } = response.body() as unknown as { errors: Array<{ code: string }> }
        assert.equal(errors[0].code, 'E_ACCOUNT_KIT_UNVERIFIED_EMAIL')
      } else {
        response.assertBody({ reports: [] })
        const [issued] = await User.accessTokens.all(user)
        await User.accessTokens.delete(user, issued.identifier)
        const revoked = await client.visit('reports.index').bearerToken(token)
        revoked.assertStatus(401)
      }
    }
  }).skip(isSessionStrategy, ACCESS_TOKENS_ONLY)
})
