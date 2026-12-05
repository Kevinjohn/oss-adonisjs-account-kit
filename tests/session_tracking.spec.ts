import { test } from '@japa/runner'
import { DateTime, Settings } from 'luxon'
import {
  E_INVALID_CREDENTIALS,
  E_ACCOUNT_KIT_INVALID_SESSION,
  E_ACCOUNT_KIT_UNVERIFIED_EMAIL,
} from '../src/errors.ts'
import { pruneExpired } from '../src/maintenance.ts'
import ManagedAccountMiddleware from '../src/http/managed_account_middleware.ts'
import { createManagedGuard } from '../src/http/guard.ts'
import { fakeAuthenticator, fakeManagedHttp } from './helpers/managed_http_fakes.ts'
import { protectedContext } from './helpers/protected_context.ts'
import { hashToken } from '../src/tokens.ts'
import type { AccountKitConfig, CurrentAccountInput, UserId } from '../src/types.ts'
import { useTestApp } from './helpers/app.ts'
import { insertUser, makeService, tokenFrom } from './helpers/fakes.ts'
import { clientChallenge, provider, verifier } from './helpers/social_identity.ts'
import { dbTime } from './helpers/db_time.ts'

const minutesAgo = (minutes: number) => DateTime.utc().minus({ minutes })

/** A session guard adapter that remembers what the real guard would store in the session. */
function sessionGuard() {
  const established: unknown[][] = []
  let stored: { revision: string | null; handle?: string } | undefined
  return {
    established,
    input(userId: UserId): CurrentAccountInput {
      return {
        userId,
        revision: stored!.revision,
        ...(stored?.handle ? { sessionHandle: stored.handle } : {}),
      }
    },
    guard: {
      strategy: 'session' as const,
      name: 'web',
      async establish(...args: [UserId, string | null, string?]) {
        established.push(args)
        stored = { revision: args[1], handle: args[2] }
        return 'cookie'
      },
      async terminate() {},
    },
  }
}

test.group('session registry', (group) => {
  const kit = useTestApp(group)
  const service = (overrides: Partial<AccountKitConfig> = {}) =>
    makeService(kit, {
      enabled: [
        'passwordReset',
        'emailVerification',
        'emailPasswordManagement',
        'sessionManagement',
      ],
      authentication: { strategy: 'session', guard: 'web' },
      minRequestMs: 0,
      ...overrides,
    })
  const login = async (
    account: ReturnType<typeof service>['account'],
    session = sessionGuard(),
    sessionLabel?: string
  ) => {
    await account.authentication.login(
      { email: 'person@example.test', password: 'password123', clientKey: 'client', sessionLabel },
      session.guard
    )
    return session
  }

  test('login hands the guard a handle and stores only its hash with the label', async ({
    assert,
  }) => {
    const user = await insertUser(kit)
    const { account } = service()
    const session = await login(account, undefined, 'x'.repeat(300))
    const [[id, revision, handle]] = session.established
    assert.equal(id, user.id)
    assert.isNull(revision)
    assert.match(handle as string, /^[\w-]{43}$/)
    const rows = await kit.db.from('account_sessions')
    assert.lengthOf(rows, 1)
    assert.equal(rows[0].handle_hash, hashToken(handle as string))
    assert.equal(rows[0].label, 'x'.repeat(255))
    assert.equal(String(rows[0].user_id), String(user.id))
    const lifetime =
      new Date(rows[0].expires_at).getTime() - new Date(rows[0].last_seen_at).getTime()
    assert.equal(lifetime, 30 * 24 * 60 * 60 * 1000)
    const signedIn = await account.authentication.current(session.input(user.id))
    assert.equal(signedIn.id, user.id)
  })

  test('without the capability the guard gets no handle and current needs none', async ({
    assert,
  }) => {
    const user = await insertUser(kit)
    const { account } = makeService(kit, {
      authentication: { strategy: 'session', guard: 'web' },
      minRequestMs: 0,
    })
    const session = await login(account)
    assert.deepEqual(session.established, [[user.id, null]])
    assert.lengthOf(await kit.db.from('account_sessions'), 0)
    const plain = await account.authentication.current({ userId: user.id, revision: null })
    assert.equal(plain.id, user.id)
  })

  test('turning the capability off keeps checking the handles sessions still carry', async ({
    assert,
    cleanup,
  }) => {
    const user = await insertUser(kit)
    const { account: tracked } = service()
    const kept = await login(tracked)
    const revoked = await login(tracked)
    assert.deepEqual(
      await tracked.authentication.sessions.revokeOthers({ current: kept.input(user.id) }),
      {
        count: 1,
      }
    )
    const { account } = makeService(kit, {
      authentication: { strategy: 'session', guard: 'web' },
      minRequestMs: 0,
    })
    await assert.rejects(
      () => account.authentication.current(revoked.input(user.id)),
      E_ACCOUNT_KIT_INVALID_SESSION
    )
    await assert.rejects(
      () => account.authentication.withCurrent(revoked.input(user.id), async () => {}),
      E_ACCOUNT_KIT_INVALID_SESSION
    )
    assert.propertyVal(await account.authentication.current(kept.input(user.id)), 'id', user.id)
    // Signing out deletes the row, so a copy of the session that still carries the handle is out.
    const signedOut = await login(tracked)
    await account.authentication.revokeCredential(
      signedOut.guard,
      undefined,
      signedOut.input(user.id)
    )
    await assert.rejects(
      () => account.authentication.current(signedOut.input(user.id)),
      E_ACCOUNT_KIT_INVALID_SESSION
    )
    const fresh = await login(account)
    assert.deepEqual(fresh.input(user.id), { userId: user.id, revision: null })
    assert.propertyVal(await account.authentication.current(fresh.input(user.id)), 'id', user.id)

    // The managed session guard reads the handle from the session and forwards it.
    const reader = createManagedGuard({
      strategy: 'session',
      name: 'web',
      loadUser: async () => ({ findOrFail: async () => ({ id: user.id }) }),
    })
    const middleware = new ManagedAccountMiddleware({
      kit: async () => account,
      guard: reader,
      active: false,
    })
    const browser = async (values: Record<string, unknown>) => {
      const { context, config } = await protectedContext()
      return Object.assign(context, {
        auth: fakeAuthenticator({ id: user.id }),
        session: { config, get: (key: string) => values[key] },
      }) as never
    }
    const stored = (input: CurrentAccountInput) => ({
      accountKitRevision: input.revision ?? '',
      ...(input.sessionHandle ? { accountKitSession: input.sessionHandle } : {}),
    })
    await assert.rejects(
      async () =>
        middleware.handle(await browser(stored(revoked.input(user.id))), async () => {
          assert.fail('revoked sign-in reached the next middleware')
        }),
      E_ACCOUNT_KIT_INVALID_SESSION
    )
    for (const live of [kept, fresh])
      assert.equal(
        await middleware.handle(await browser(stored(live.input(user.id))), async () => 'next'),
        'next'
      )

    // Without the registry table a presented handle fails closed; a session without one passes.
    await kit.db.connection().schema.renameTable('account_sessions', 'account_sessions_hidden')
    cleanup(() =>
      kit.db.connection().schema.renameTable('account_sessions_hidden', 'account_sessions')
    )
    await assert.rejects(
      () => account.authentication.current(kept.input(user.id)),
      E_ACCOUNT_KIT_INVALID_SESSION
    )
    assert.propertyVal(await account.authentication.current(fresh.input(user.id)), 'id', user.id)
    await account.authentication.revokeCredential(kept.guard, undefined, kept.input(user.id))
  })

  test('missing, foreign and expired handles are rejected without deleting rows', async ({
    assert,
  }) => {
    const user = await insertUser(kit)
    const other = await insertUser(kit, { email: 'other@example.test' })
    const { account } = service()
    const mine = await login(account)
    const theirs = sessionGuard()
    await account.authentication.login(
      { email: other.email, password: 'password123', clientKey: 'client' },
      theirs.guard
    )
    // A session from before the capability was enabled has no handle.
    await assert.rejects(
      () => account.authentication.current({ userId: user.id, revision: null }),
      E_ACCOUNT_KIT_INVALID_SESSION
    )
    await assert.rejects(
      () =>
        account.authentication.current({
          ...mine.input(user.id),
          sessionHandle: theirs.input(other.id).sessionHandle,
        }),
      E_ACCOUNT_KIT_INVALID_SESSION
    )
    await kit.db
      .from('account_sessions')
      .where('user_id', user.id)
      .update({ expires_at: dbTime(kit, minutesAgo(1)) })
    await assert.rejects(
      () => account.authentication.current(mine.input(user.id)),
      E_ACCOUNT_KIT_INVALID_SESSION
    )
    assert.lengthOf(await kit.db.from('account_sessions'), 2)
    const stillSignedIn = await account.authentication.current(theirs.input(other.id))
    assert.equal(stillSignedIn.id, other.id)
  })

  test('accepted credentials extend a sign-in at most once per interval; canAccess denials never', async ({
    assert,
  }) => {
    const user = await insertUser(kit)
    let allowed = true
    const { account } = service({
      authentication: { strategy: 'session', guard: 'web', canAccess: async () => allowed },
    })
    const session = await login(account)
    const row = () => kit.db.from('account_sessions').first()
    const issued = await row()
    await account.authentication.current(session.input(user.id))
    assert.deepEqual(await row(), issued)

    const staleSeen = minutesAgo(6)
    const stale = {
      last_seen_at: dbTime(kit, staleSeen),
      expires_at: dbTime(kit, DateTime.utc().plus({ days: 1 })),
    }
    await kit.db.from('account_sessions').update(stale)
    allowed = false
    await assert.rejects(
      () => account.authentication.current(session.input(user.id)),
      E_ACCOUNT_KIT_INVALID_SESSION
    )
    const untouched = await row()
    assert.equal(new Date(untouched.last_seen_at).getTime(), staleSeen.toMillis())

    allowed = true
    await account.authentication.current(session.input(user.id))
    const touched = await row()
    assert.isAbove(new Date(touched.last_seen_at).getTime(), Date.now() - 60_000)
    assert.isAbove(new Date(touched.expires_at).getTime(), Date.now() + 29 * 24 * 60 * 60 * 1000)
  })

  test('requireActive denies an inactive credential without refreshing its activity', async ({
    assert,
    cleanup,
  }) => {
    const originalNow = Settings.now
    let now = DateTime.utc().startOf('second').toMillis()
    Settings.now = () => now
    cleanup(() => {
      Settings.now = originalNow
    })
    const user = await insertUser(kit, { verified: false })
    const { account } = service()
    const session = await login(account)
    const before = await kit.db.from('account_sessions').first()
    assert.equal(new Date(before.last_seen_at).getTime(), now)

    now += 6 * 60 * 1000
    await assert.rejects(
      () => account.authentication.requireActive(session.input(user.id)),
      E_ACCOUNT_KIT_UNVERIFIED_EMAIL
    )
    assert.deepEqual(await kit.db.from('account_sessions').first(), before)

    const limited = await account.authentication.current(session.input(user.id))
    assert.equal(limited.id, user.id)
    assert.isFalse(limited.active)
    const touched = await kit.db.from('account_sessions').first()
    assert.equal(new Date(touched.last_seen_at).getTime(), now)
    assert.equal(new Date(touched.expires_at).getTime(), now + 30 * 24 * 60 * 60 * 1000)
  })

  test('a failed post-issuance check stores no row and terminates the credential', async ({
    assert,
  }) => {
    await insertUser(kit)
    let checks = 0
    const { account } = service({
      authentication: {
        strategy: 'session',
        guard: 'web',
        canAccess: async () => ++checks !== 2,
      },
    })
    const terminated: unknown[] = []
    const session = sessionGuard()
    await assert.rejects(
      () =>
        account.authentication.login(
          { email: 'person@example.test', password: 'password123', clientKey: 'client' },
          {
            ...session.guard,
            terminate: async (credential?: string) => void terminated.push(credential),
          }
        ),
      E_INVALID_CREDENTIALS
    )
    assert.deepEqual(terminated, ['cookie'])
    assert.lengthOf(await kit.db.from('account_sessions'), 0)
  })

  test('logout with the current input removes only that sign-in', async ({ assert }) => {
    const user = await insertUser(kit)
    const { account } = service()
    const first = await login(account)
    const second = await login(account)
    await account.authentication.revokeCredential(first.guard, undefined)
    assert.lengthOf(await kit.db.from('account_sessions'), 2)
    await account.authentication.revokeCredential(first.guard, undefined, first.input(user.id))
    const rows = await kit.db.from('account_sessions')
    assert.deepEqual(
      rows.map((row) => row.handle_hash),
      [hashToken(second.input(user.id).sessionHandle!)]
    )
  })

  test('every credential change signs out every session', async ({ assert }) => {
    const user = await insertUser(kit)
    const { account, recorder } = service()
    const live = () => kit.db.from('account_sessions').where('user_id', user.id)

    await login(account)
    await account.emailPasswordManagement.changePassword({
      actorId: user.id,
      currentPassword: 'password123',
      newPassword: 'newPassword123',
    })
    assert.lengthOf(await live(), 0, 'password change')

    await account.authentication.login(
      { email: user.email, password: 'newPassword123', clientKey: 'client' },
      sessionGuard().guard
    )
    await account.passwordReset.request({ email: user.email, clientKey: 'reset' })
    const reset = tokenFrom(
      recorder.calls.findLast((call) => call.method === 'passwordResetProvision')!.args[1]
    )
    await account.passwordReset.reset({ token: reset, password: 'password123' })
    assert.lengthOf(await live(), 0, 'password reset')

    await login(account)
    await account.authentication.changeRestriction({ userId: user.id, change: async () => {} })
    assert.lengthOf(await live(), 0, 'restriction change')

    // The registry is cleared even while the capability is off.
    await login(account)
    const off = makeService(kit, { authentication: { strategy: 'session', guard: 'web' } })
    await off.account.authentication.changeRestriction({ userId: user.id, change: async () => {} })
    assert.lengthOf(await live(), 0, 'capability off')
  })

  test('social handoff redemption issues a handle too', async ({ assert }) => {
    const { account } = makeService(kit, {
      enabled: ['socialAuthentication', 'emailVerification', 'sessionManagement'],
      registration: { availability: 'open' },
      socialAuthentication: {
        providers: { google: provider('handoff-subject', 'handoff@example.test', true) },
      },
      authentication: { strategy: 'session', guard: 'web' },
    })
    const start = await account.socialAuthentication.begin({
      provider: 'google',
      intent: 'login',
      clientChallenge,
    })
    const result = await account.socialAuthentication.callback({ state: start.state, callback: {} })
    if (!('handoffCode' in result) || !result.handoffCode) throw new Error('Expected handoff')
    const session = sessionGuard()
    const exchanged = await account.socialAuthentication.redeemHandoff({
      code: result.handoffCode,
      verifier,
      guard: session.guard,
    })
    const handle = session.input(exchanged.account.id).sessionHandle!
    assert.match(handle, /^[\w-]{43}$/)
    const rows = await kit.db.from('account_sessions')
    assert.deepEqual(
      rows.map((row) => row.handle_hash),
      [hashToken(handle)]
    )
    await account.authentication.current(session.input(exchanged.account.id))
  })

  test('activity slides the idle expiry up to the creation deadline', async ({
    assert,
    cleanup,
  }) => {
    const originalNow = Settings.now
    const issued = DateTime.utc().startOf('second').toMillis()
    let now = issued
    Settings.now = () => now
    cleanup(() => {
      Settings.now = originalNow
    })
    const user = await insertUser(kit)
    const { account } = service({ sessionManagement: { idleExpiry: '10m', absoluteExpiry: '15m' } })
    const browser = await login(account)
    const current = browser.input(user.id)
    const row = () => kit.db.from('account_sessions').firstOrFail()
    const issuedRow = await row()
    assert.equal(new Date(issuedRow.expires_at).getTime(), issued + 10 * 60_000)
    now += 6 * 60_000
    await account.authentication.withCurrent(current, async ({ account: signedIn }) => {
      assert.equal(signedIn.id, user.id)
    })
    const deadline = issued + 15 * 60_000
    const touched = await row()
    assert.equal(new Date(touched.expires_at).getTime(), deadline)
    now = deadline - 1
    const middleware = new ManagedAccountMiddleware({
      kit: async () => account,
      guard: { name: 'web', strategy: 'session', current: async () => current },
      active: true,
    })
    const context = fakeManagedHttp().context()
    assert.equal(await middleware.handle(context, async () => user.id), user.id)
    now = deadline
    await assert.rejects(
      () =>
        middleware.handle(context, async () => {
          assert.fail('expired request reached the next middleware')
        }),
      E_ACCOUNT_KIT_INVALID_SESSION
    )
    await assert.rejects(
      () =>
        account.authentication.withCurrent(current, async () => {
          assert.fail('expired session reached the protected operation')
        }),
      E_ACCOUNT_KIT_INVALID_SESSION
    )
  })

  test('a shorter policy applies to stored sign-ins on access, listing and maintenance', async ({
    assert,
    cleanup,
  }) => {
    const originalNow = Settings.now
    const issued = DateTime.utc().startOf('second').toMillis()
    let now = issued
    Settings.now = () => now
    cleanup(() => {
      Settings.now = originalNow
    })
    const user = await insertUser(kit)
    const legacy = service().account
    const older = await login(legacy, undefined, 'older')
    now += 5 * 60_000
    const newer = await login(legacy, undefined, 'newer')
    const limited = service({
      sessionManagement: { idleExpiry: '15m', absoluteExpiry: '15m' },
    }).account
    const current = newer.input(user.id)
    const deadline = issued + 15 * 60_000
    const listed = await limited.authentication.sessions.list({ current })
    assert.deepEqual(
      listed.map(({ label, expiresAt }) => [label, expiresAt]),
      [
        ['newer', new Date(deadline + 5 * 60_000).toISOString()],
        ['older', new Date(deadline).toISOString()],
      ]
    )
    now = deadline
    await assert.rejects(
      () => limited.authentication.current(older.input(user.id)),
      E_ACCOUNT_KIT_INVALID_SESSION
    )
    const remaining = await limited.authentication.sessions.list({ current })
    assert.deepEqual(
      remaining.map(({ label }) => label),
      ['newer']
    )
    const standalone = await pruneExpired(kit.db, { dryRun: true })
    const dryRun = await limited.maintenance.prune({ dryRun: true })
    assert.equal(standalone.sessions, 0)
    assert.equal(dryRun.sessions, 1)
    assert.lengthOf(await kit.db.from('account_sessions'), 2)
    const pruned = await limited.maintenance.prune()
    assert.equal(pruned.sessions, 1)
    const survivor = await kit.db.from('account_sessions').firstOrFail()
    assert.equal(survivor.label, 'newer')
  })

  test('a shorter idle expiry applies to existing sign-ins on access, listing and pruning', async ({
    assert,
    cleanup,
  }) => {
    const originalNow = Settings.now
    const issued = DateTime.utc().startOf('second').toMillis()
    let now = issued
    Settings.now = () => now
    cleanup(() => {
      Settings.now = originalNow
    })
    const user = await insertUser(kit)
    const legacy = service({ sessionManagement: { idleExpiry: '30d' } }).account
    const idle = await login(legacy, undefined, 'idle')

    const shortened = service({ sessionManagement: { idleExpiry: '10m' } }).account
    now += 11 * 60_000
    const live = await login(shortened, undefined, 'live')

    await assert.rejects(
      () => shortened.authentication.current(idle.input(user.id)),
      E_ACCOUNT_KIT_INVALID_SESSION
    )
    const listed = await shortened.authentication.sessions.list({ current: live.input(user.id) })
    assert.deepEqual(
      listed.map(({ label, expiresAt }) => [label, expiresAt]),
      [['live', new Date(now + 10 * 60_000).toISOString()]]
    )
    const standalone = await pruneExpired(kit.db, { dryRun: true })
    const dryRun = await shortened.maintenance.prune({ dryRun: true })
    assert.equal(standalone.sessions, 0)
    assert.equal(dryRun.sessions, 1)
    assert.lengthOf(await kit.db.from('account_sessions'), 2)
    const pruned = await shortened.maintenance.prune()
    assert.equal(pruned.sessions, 1)
    const survivor = await kit.db.from('account_sessions').firstOrFail()
    assert.equal(survivor.label, 'live')
  })

  test('prune removes expired sign-ins and keeps a recently extended one', async ({ assert }) => {
    const user = await insertUser(kit)
    const { account } = service()
    await login(account)
    await login(account)
    const [expired, live] = await kit.db.from('account_sessions').orderBy('id')
    await kit.db
      .from('account_sessions')
      .where('id', expired.id)
      .update({ expires_at: dbTime(kit, minutesAgo(1)) })
    const dryRun = await pruneExpired(kit.db, { dryRun: true })
    assert.equal(dryRun.sessions, 1)
    const pruned = await pruneExpired(kit.db)
    assert.equal(pruned.sessions, 1)
    const left = await kit.db.from('account_sessions').where('user_id', user.id)
    assert.deepEqual(
      left.map((row) => row.id),
      [live.id]
    )
  })
})
