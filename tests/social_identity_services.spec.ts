import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import { dbTime } from './helpers/db_time.ts'
import { useTestApp } from './helpers/app.ts'
import { insertUser, makeService } from './helpers/fakes.ts'
import { clientChallenge, current, provider } from './helpers/social_identity.ts'
import { makeUsersAdapter } from './helpers/users_adapter.ts'

test.group('social identity services', (group) => {
  const kit = useTestApp(group)

  test('resolves an existing provider subject even after its email changes', async ({ assert }) => {
    let upstream = provider('subject-1', 'first@example.test', true)
    const google = { ...upstream, resolve: () => upstream.resolve() }
    const { account } = makeService(kit, {
      enabled: ['socialAuthentication', 'emailVerification'],
      socialAuthentication: { providers: { google } },
      registration: { availability: 'open' },
      authentication: { strategy: 'session', guard: 'web' },
    })
    const first = await account.socialAuthentication.begin({
      provider: 'google',
      intent: 'login',
      clientChallenge,
    })
    const created = await account.socialAuthentication.callback({
      state: first.state,
      callback: {},
    })
    assert.equal(created.status, 'new')
    if (created.status !== 'new' || !('userId' in created))
      throw new Error('Expected a newly created account')
    upstream = provider('subject-1', 'changed@example.test', true)
    const again = await account.socialAuthentication.begin({
      provider: 'google',
      intent: 'login',
      clientChallenge,
    })
    const linked = await account.socialAuthentication.callback({ state: again.state, callback: {} })
    assert.equal(linked.status, 'linked')
    if (linked.status !== 'linked') throw new Error('Expected linked account')
    assert.equal(linked.userId, created.userId)
    const user = await kit.db.from('users').where('id', created.userId).first()
    assert.equal(user.email, 'first@example.test')
  })

  test('does not merge a verified provider email with an existing local account', async ({
    assert,
  }) => {
    const local = await insertUser(kit)
    const { account } = makeService(kit, {
      enabled: ['socialAuthentication', 'emailVerification'],
      socialAuthentication: {
        providers: { google: provider('subject-2', local.email, true) },
      },
      registration: { availability: 'open' },
      authentication: { strategy: 'session', guard: 'web' },
    })
    const start = await account.socialAuthentication.begin({
      provider: 'google',
      intent: 'login',
      clientChallenge,
    })
    const result = await account.socialAuthentication.callback({ state: start.state, callback: {} })
    assert.equal(result.status, 'link_required')
    if (result.status !== 'link_required') throw new Error('Expected linking continuation')
    assert.isFalse('userId' in result)
    assert.lengthOf(await kit.db.from('social_identities'), 0)
  })

  test('consumes the callback state once and rejects an intent swap', async ({ assert }) => {
    const { account } = makeService(kit, {
      enabled: ['socialAuthentication', 'emailVerification'],
      socialAuthentication: {
        providers: { google: provider('subject-3', 'new@example.test', true) },
      },
      registration: { availability: 'open' },
      authentication: { strategy: 'session', guard: 'web' },
    })
    const start = await account.socialAuthentication.begin({
      provider: 'google',
      intent: 'login',
      clientChallenge,
    })
    await assert.rejects(
      () =>
        account.socialAuthentication.callback({
          state: start.state,
          provider: 'github',
          callback: {},
        }),
      'Invalid social transaction'
    )
    await assert.rejects(
      () =>
        account.socialAuthentication.callback({ state: start.state, callback: {}, intent: 'link' }),
      'Invalid social transaction'
    )
    await account.socialAuthentication.callback({ state: start.state, callback: {} })
    await assert.rejects(
      () => account.socialAuthentication.callback({ state: start.state, callback: {} }),
      'Invalid social transaction'
    )
  })

  test('signing in again before activation resends the activation', async ({ assert }) => {
    const service = makeService(kit, {
      enabled: ['socialAuthentication', 'emailVerification'],
      socialAuthentication: {
        providers: { google: provider('subject-1', 'new@example.test', false) },
      },
      registration: { availability: 'open' },
      authentication: { strategy: 'session', guard: 'web' },
    })
    const signIn = async () => {
      const start = await service.account.socialAuthentication.begin({
        provider: 'google',
        intent: 'login',
        clientChallenge,
      })
      return service.account.socialAuthentication.callback({ state: start.state, callback: {} })
    }
    const activations = () =>
      service.recorder.calls.filter((call) => call.method === 'accountActivationProvision').length
    assert.deepEqual(await signIn(), {
      kind: 'verification_required',
      status: 'new',
      emailVerificationRequired: true,
    })
    assert.equal(activations(), 1)
    // Past the duplicate-send window, so the second sign-in issues a fresh activation.
    await kit.db
      .from('email_verification_tokens')
      .update({ created_at: dbTime(kit, DateTime.utc().minus({ hours: 1 })) })
    assert.deepEqual(await signIn(), {
      kind: 'verification_required',
      status: 'new',
      emailVerificationRequired: true,
    })
    assert.equal(activations(), 2)
    assert.lengthOf(await kit.db.from('users'), 1)
  })
  test('signing in again before activation keeps verification_required when the resend is throttled', async ({
    assert,
  }) => {
    const service = makeService(kit, {
      enabled: ['socialAuthentication', 'emailVerification'],
      socialAuthentication: {
        providers: { google: provider('subject-1', 'new@example.test', false) },
      },
      registration: { availability: 'open' },
      authentication: { strategy: 'session', guard: 'web' },
      throttle: { requests: 1, duration: '1h' },
    })
    const signIn = async () => {
      const start = await service.account.socialAuthentication.begin({
        provider: 'google',
        intent: 'login',
        clientChallenge,
      })
      return service.account.socialAuthentication.callback({ state: start.state, callback: {} })
    }
    const expected = {
      kind: 'verification_required',
      status: 'new',
      emailVerificationRequired: true,
    }
    assert.deepEqual(await signIn(), expected)
    // The first activation spent the whole verification budget.
    assert.deepEqual(await signIn(), expected)
    assert.lengthOf(
      service.recorder.calls.filter((call) => call.method === 'accountActivationProvision'),
      1
    )
  })
  test('passes an activation AggregateError after social signup on unchanged', async ({
    assert,
  }) => {
    const base = makeUsersAdapter(kit.db, kit.hash)
    const failure = new AggregateError([new Error('work'), new Error('rollback')], 'double fault')
    const users = {
      ...base,
      // Only activation reads the user outside the signup transaction.
      findById: async (...args: Parameters<typeof base.findById>) => {
        if (args[1] === undefined) throw failure
        return base.findById(...args)
      },
    }
    const { account } = makeService(kit, {
      users,
      enabled: ['socialAuthentication', 'emailVerification'],
      socialAuthentication: {
        providers: { google: provider('subject-1', 'new@example.test', false) },
      },
      registration: { availability: 'open' },
      authentication: { strategy: 'session', guard: 'web' },
    })
    const start = await account.socialAuthentication.begin({
      provider: 'google',
      intent: 'login',
      clientChallenge,
    })
    const error = await account.socialAuthentication
      .callback({ state: start.state, callback: {} })
      .then(
        () => undefined,
        (rejection: unknown) => rejection
      )
    assert.strictEqual(error, failure)
    assert.lengthOf(await kit.db.from('users'), 1)
  })
  test('links a caller whose current id is a numeric string and refuses other callers', async ({
    assert,
  }) => {
    const user = await insertUser(kit)
    const other = await insertUser(kit, { email: 'other@example.test' })
    const { account } = makeService(kit, {
      enabled: ['socialAuthentication', 'emailVerification'],
      registration: { availability: 'open' },
      socialAuthentication: { providers: { google: provider('string-id-subject', null, false) } },
      authentication: { strategy: 'session', guard: 'web' },
    })
    const caller = current(String(user.id))
    const start = await account.socialAuthentication.begin({
      provider: 'google',
      intent: 'link',
      clientChallenge,
      current: caller,
    })
    const proof = await account.socialAuthentication.provePassword({
      current: caller,
      password: 'password123',
      purpose: 'social_link',
    })
    for (const refused of [current(String(other.id)), undefined])
      await assert.rejects(
        () =>
          account.socialAuthentication.callback({
            state: start.state,
            callback: {},
            current: refused,
            proof,
          }),
        'Invalid social transaction'
      )
    const linked = await account.socialAuthentication.callback({
      state: start.state,
      callback: {},
      current: caller,
      proof,
    })
    assert.equal(linked.status, 'linked')
    assert.lengthOf(await kit.db.from('social_identities').where('user_id', user.id), 1)
  })
})
