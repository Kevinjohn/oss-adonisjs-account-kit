import { test } from '@japa/runner'
import {
  E_ACCOUNT_KIT_INVALID_INPUT,
  E_ACCOUNT_KIT_SOCIAL_PROOF_INVALID,
  E_ACCOUNT_KIT_SOCIAL_TRANSACTION_INVALID,
  E_ACCOUNT_KIT_SOCIAL_USER_NOT_FOUND,
  E_ACCOUNT_KIT_UNVERIFIED_EMAIL,
} from '../src/errors.ts'
import { generateToken, hashToken } from '../src/tokens.ts'
import type { AccountKitConfig, SocialProvider } from '../src/types.ts'
import { useTestApp } from './helpers/app.ts'
import { dbTime } from './helpers/db_time.ts'
import { insertUser, makeService, tokenFrom } from './helpers/fakes.ts'
import { clientChallenge, current, provider } from './helpers/social_identity.ts'

test.group('social transaction transitions', (group) => {
  const kit = useTestApp(group)
  const email = 'diana.prince@example.test'
  const subject = 'wonder-woman'

  function service(google: SocialProvider, options: Partial<AccountKitConfig> = {}) {
    return makeService(kit, {
      enabled: ['socialAuthentication', 'emailVerification'],
      authentication: { strategy: 'session', guard: 'web' },
      socialAuthentication: { providers: { google } },
      ...options,
    })
  }
  const login = { intent: 'login', provider: 'google', clientChallenge } as const

  test('the generated schema rejects inconsistent purpose, actor and continuation fields', async ({
    assert,
  }) => {
    const user = await insertUser(kit, { email })
    const row = {
      provider: 'google',
      intent: 'login',
      client_challenge: clientChallenge,
      hash: 'a'.repeat(64),
      expires_at: dbTime(kit),
      created_at: dbTime(kit),
    }
    for (const invalid of [
      { intent: 'LOGIN' },
      { user_id: user.id },
      { intent: 'reauth', user_id: user.id },
      { intent: 'confirm', user_id: user.id },
      { intent: 'registration', email_verified: false },
      { intent: 'registration', provider_user_id: subject, email_verified: true },
    ])
      await assert.rejects(
        () => kit.db.table('social_transactions').insert({ ...row, ...invalid }),
        /check constraint|state_check/i
      )
    assert.isEmpty(await kit.db.from('social_transactions'))
  })

  test('provider authorization errors discard both login and confirmation state', async ({
    assert,
  }) => {
    const failure = new Error('Diana Prince provider unavailable')
    let fail = true
    const google = {
      ...provider(subject, email, false),
      async authorizationUrl(state: string) {
        if (fail) throw failure
        return `https://provider.test/start?state=${state}`
      },
    }
    const { account, recorder } = service(google)
    const social = account.socialAuthentication
    const rejected = await social.begin(login).catch((error: unknown) => error)
    assert.strictEqual(rejected, failure)
    assert.isEmpty(await kit.db.from('social_transactions'))

    fail = false
    const start = await social.begin(login)
    await social.callback({ state: start.state, callback: {} })
    const verificationToken = tokenFrom(recorder.calls[0].args[1])
    fail = true
    const confirm = await social
      .beginConfirmation({ provider: 'google', verificationToken, clientChallenge })
      .catch((error: unknown) => error)
    assert.strictEqual(confirm, failure)
    assert.isEmpty(await kit.db.from('social_transactions'))
    assert.isTrue(await account.emailVerification.inspect({ token: verificationToken }))
  })

  test('social confirmation checks the stored activation proof against the current address', async ({
    assert,
  }) => {
    const { account, recorder } = service(provider(subject, email, false))
    const social = account.socialAuthentication
    const start = await social.begin(login)
    await social.callback({ state: start.state, callback: {} })
    const verificationToken = tokenFrom(recorder.calls[0].args[1])
    await kit.db
      .from('email_verification_tokens')
      .update({ current_email: 'bruce.wayne@example.test' })
    await assert.rejects(
      () => social.beginConfirmation({ provider: 'google', verificationToken, clientChallenge }),
      E_ACCOUNT_KIT_SOCIAL_TRANSACTION_INVALID
    )
    assert.isEmpty(await kit.db.from('social_transactions'))
  })

  for (const continuation of [false, true]) {
    test(`verified signup checks policy against its transactional user (continuation: ${continuation})`, async ({
      assert,
    }) => {
      let lookedUp = false
      const { account } = service(provider(subject, email, true), {
        registration: { availability: continuation ? 'application' : 'open' },
        authentication: {
          strategy: 'session',
          guard: 'web',
          canAccess: async (user, trx) => {
            const row = await trx.from('users').where('id', user.id).firstOrFail()
            assert.equal(row.email, email)
            assert.isNotNull(row.email_verified_at)
            lookedUp = true
            return false
          },
        },
      })
      const social = account.socialAuthentication
      const start = await social.begin(login)
      if (continuation) {
        const result = await social.callback({ state: start.state, callback: {} })
        if (!('continuation' in result)) throw new Error('Expected registration continuation')
        await assert.rejects(
          () =>
            social.completeRegistration({
              continuation: result.continuation,
              admit: async () => {},
            }),
          E_ACCOUNT_KIT_SOCIAL_USER_NOT_FOUND
        )
      } else {
        await assert.rejects(
          () => social.callback({ state: start.state, callback: {} }),
          E_ACCOUNT_KIT_SOCIAL_USER_NOT_FOUND
        )
      }
      assert.isTrue(lookedUp)
      for (const table of ['users', 'social_identities', 'social_handoff_codes'])
        assert.isEmpty(await kit.db.from(table))
    })
  }

  test('preserves expected provider proof and validation error classes', async ({ assert }) => {
    let refusal: Error = new E_ACCOUNT_KIT_SOCIAL_PROOF_INVALID()
    const { account } = service({
      ...provider(subject, email, true),
      verifyFreshAuthentication: async () => {
        throw refusal
      },
    })
    const social = account.socialAuthentication
    const loginState = await social.begin(login)
    const created = await social.callback({ state: loginState.state, callback: {} })
    if (!('userId' in created)) throw new Error('Expected social user')
    for (const failure of [
      new E_ACCOUNT_KIT_SOCIAL_PROOF_INVALID(),
      new E_ACCOUNT_KIT_INVALID_INPUT(),
    ]) {
      refusal = failure
      const state = await social.begin({
        ...login,
        intent: 'reauth',
        purpose: 'email_change',
        current: current(created.userId),
      })
      const actual = await social
        .callback({
          state: state.state,
          callback: {},
          current: current(created.userId),
        })
        .catch((error: unknown) => error)
      assert.strictEqual(actual, failure)
    }
  })

  test('password accounts receive only usable proofs and cannot start provider reauthentication', async ({
    assert,
  }) => {
    const user = await insertUser(kit, { email })
    let starts = 0
    const { account } = service({
      ...provider(subject, email, true),
      async authorizationUrl() {
        starts++
        return 'https://provider.test/start'
      },
      verifyFreshAuthentication: async () => null,
    })
    const social = account.socialAuthentication
    await assert.rejects(
      () =>
        social.provePassword({
          current: current(user.id),
          password: 'password123',
          purpose: 'email_change',
        }),
      E_ACCOUNT_KIT_SOCIAL_PROOF_INVALID
    )
    await assert.rejects(
      () =>
        social.begin({
          ...login,
          intent: 'reauth',
          purpose: 'email_change',
          current: current(user.id),
        }),
      E_ACCOUNT_KIT_SOCIAL_PROOF_INVALID
    )
    assert.equal(starts, 0)
    assert.isEmpty(await kit.db.from('social_transactions'))
    assert.isEmpty(await kit.db.from('social_sensitive_proofs'))
  })

  test('link checks staged proof eligibility and spends the fresher callback proof when supplied', async ({
    assert,
  }) => {
    const user = await insertUser(kit, { email })
    const { account } = service(provider(subject, email, true))
    const social = account.socialAuthentication
    const base = { ...login, intent: 'link' as const, current: current(user.id) }
    const wrong = await social.provePassword({
      current: base.current,
      password: 'password123',
      purpose: 'social_unlink',
    })
    await assert.rejects(
      () => social.begin({ ...base, proof: wrong }),
      E_ACCOUNT_KIT_SOCIAL_PROOF_INVALID
    )
    assert.isEmpty(await kit.db.from('social_transactions'))
    const staged = await social.provePassword({
      current: base.current,
      password: 'password123',
      purpose: 'social_link',
    })
    const state = await social.begin({ ...base, proof: staged })
    const fresh = await social.provePassword({
      current: base.current,
      password: 'password123',
      purpose: 'social_link',
    })
    await social.callback({ state: state.state, callback: {}, current: base.current, proof: fresh })
    const proofs = await kit.db.from('social_sensitive_proofs').where('purpose', 'social_link')
    assert.deepEqual(
      proofs.map((row) => row.hash),
      [hashToken(staged)]
    )
  })
  for (const boundary of ['begin', 'callback'] as const) {
    test(`an active account with an unconfirmed address cannot link at ${boundary}`, async ({
      assert,
    }) => {
      const user = await insertUser(kit, { email })
      const { account } = service(provider(subject, email, true))
      const social = account.socialAuthentication
      const actor = current(user.id)
      const proof = await social.provePassword({
        current: actor,
        password: 'password123',
        purpose: 'social_link',
      })
      const link = { ...login, intent: 'link' as const, current: actor, proof }
      const started = boundary === 'callback' ? await social.begin(link) : undefined
      const state = started?.state
      await kit.db.from('users').where('id', user.id).update({ email_verified_at: null })

      const latest = await kit.db.from('users').where('id', user.id).firstOrFail()
      assert.isNull(latest.unverified_email)
      assert.isNull(latest.email_verified_at)
      await assert.rejects(
        () =>
          state ? social.callback({ state, callback: {}, current: actor }) : social.begin(link),
        E_ACCOUNT_KIT_UNVERIFIED_EMAIL
      )
      assert.isEmpty(await kit.db.from('social_identities'))
      assert.lengthOf(await kit.db.from('social_transactions'), state ? 1 : 0)
      assert.lengthOf(
        await kit.db.from('social_sensitive_proofs').where('hash', hashToken(proof)),
        1
      )
    })
  }

  test('activation clears an abandoned identity even when social sign-in is disabled', async ({
    assert,
  }) => {
    const { account, recorder } = service(provider(subject, email, false))
    const start = await account.socialAuthentication.begin(login)
    await account.socialAuthentication.callback({ state: start.state, callback: {} })
    const token = tokenFrom(recorder.calls[0].args[1])
    const passwordOnly = makeService(kit, { enabled: ['emailVerification'] }).account
    await passwordOnly.emailVerification.complete({ token, password: generateToken() })
    assert.isEmpty(await kit.db.from('social_identities'))
  })

  test('confirmation records the same timestamp for identity confirmation and update', async ({
    assert,
  }) => {
    const { account, recorder } = service(provider(subject, email, false))
    const social = account.socialAuthentication
    const start = await social.begin(login)
    await social.callback({ state: start.state, callback: {} })
    const verificationToken = tokenFrom(recorder.calls[0].args[1])
    const old = dbTime(kit, '2020-01-01T00:00:00.000Z')
    await kit.db.from('social_identities').update({ updated_at: old })
    const pending = await social.beginConfirmation({
      provider: 'google',
      verificationToken,
      clientChallenge,
    })
    await social.callback({ state: pending.state, callback: {} })
    const identity = await kit.db.from('social_identities').firstOrFail()
    assert.isNotNull(identity.confirmed_at)
    assert.deepEqual(identity.updated_at, identity.confirmed_at)
  })

  test('targeted sign-out deletes a pending handoff even when social sign-in is disabled', async ({
    assert,
  }) => {
    const { account } = service(provider(subject, email, true))
    const start = await account.socialAuthentication.begin(login)
    const result = await account.socialAuthentication.callback({ state: start.state, callback: {} })
    if (!('userId' in result)) throw new Error('Expected social user')
    assert.lengthOf(await kit.db.from('social_handoff_codes'), 1)
    const other = makeService(kit, {
      enabled: ['sessionManagement'],
      authentication: { strategy: 'session', guard: 'web' },
    }).account
    await other.authentication.sessions.revokeAllForUser({ userId: result.userId })
    assert.isEmpty(await kit.db.from('social_handoff_codes'))
  })

  test('unlink refuses a pending identity and leaves its recent proof unused', async ({
    assert,
  }) => {
    const user = await insertUser(kit, { email })
    const { account } = service(provider(subject, email, true))
    const now = dbTime(kit)
    await kit.db.table('social_identities').insert({
      user_id: user.id,
      provider: 'google',
      provider_user_id: subject,
      email,
      created_at: now,
      updated_at: now,
    })
    const identity = await kit.db.from('social_identities').firstOrFail()
    const social = account.socialAuthentication
    const actor = current(user.id)
    const proof = await social.provePassword({
      current: actor,
      password: 'password123',
      purpose: 'social_unlink',
    })
    await assert.rejects(
      () => social.unlink({ current: actor, identityId: identity.id, proof }),
      E_ACCOUNT_KIT_SOCIAL_USER_NOT_FOUND
    )
    assert.lengthOf(await kit.db.from('social_sensitive_proofs'), 1)
    assert.lengthOf(await kit.db.from('social_identities'), 1)
  })
})
