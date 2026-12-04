import { InvalidArgumentsException, RuntimeException } from '@adonisjs/core/exceptions'
import { resolveAccountKitConfig } from '../config_resolution.ts'
// An `@adonisjs/auth` session guard that authenticates through Account Kit.
import { errors, symbols } from '@adonisjs/auth'
import { SessionGuard } from '@adonisjs/auth/session'
import type { AuthClientResponse, GuardConfigProvider } from '@adonisjs/auth/types'
import type { SessionUserProviderContract } from '@adonisjs/auth/types/session'
import type { HttpContext } from '@adonisjs/core/http'
import type { ApplicationService, ConfigProvider } from '@adonisjs/core/types'
import { requireAccountAccessDecision } from '../account_access_decision.ts'
import { buildAccountProjection } from '../account_projection.ts'
import { requireConfiguredGuard } from '../authentication_config.ts'
import { establishCredential } from '../credential_issuance.ts'
import { revision } from '../credential_revision.ts'
import { lockUser, transaction } from '../db.ts'
import { E_INVALID_CREDENTIALS, E_ACCOUNT_KIT_INVALID_SESSION } from '../errors.ts'
import { createSessionGuard } from '../http/managed_session_guard.ts'
import { requireSession } from '../http/session_access.ts'
import { handleKey, revisionKey } from '../http/managed_session_request_guard.ts'
import {
  establishNativeSession,
  terminateNativeSession,
  nativeSessionVerification,
  type NativeSessionVerification,
} from '../http/native_session_contract.ts'
import type { AuthenticationGuard, CurrentAccountInput, UserId } from '../types.ts'

type RealUser<P extends SessionUserProviderContract<unknown>> = P[typeof symbols.PROVIDER_REAL_USER]

type AuthenticationState<User> =
  | { kind: 'idle' }
  | { kind: 'authenticating'; attempt: Promise<User>; verified?: NativeSessionVerification }
  | { kind: 'authenticated'; user: User; verified?: NativeSessionVerification }
  | { kind: 'unauthenticated' }
  | { kind: 'failed' }

/**
 * A session guard for `config/auth.ts` that authenticates through Account Kit: the session must
 * hold a live registry handle and the current credential revision, exactly as
 * `authentication.current` checks. `ctx.auth.use(name).user` and `ctx.auth.user` are the
 * signed-in model; `authenticateAsClient(user)` creates a real registry sign-in, so
 * `@adonisjs/auth`'s `authApiClient` provides `loginAs`.
 *
 * @example
 * ```ts
 * import type { AccountKitSessionGuard } from '@kevinjohn/adonisjs-account-kit/types/auth'
 *
 * const web: AccountKitSessionGuard<typeof userProvider> = auth.use('web')
 * const user = await web.authenticate()
 * ```
 */
export class AccountKitSessionGuard<
  UserProvider extends SessionUserProviderContract<unknown>,
> extends SessionGuard<false, UserProvider> {
  readonly #name: string
  readonly #ctx: HttpContext
  readonly #provider: UserProvider
  readonly #app: ApplicationService
  #state: AuthenticationState<RealUser<UserProvider>> = { kind: 'idle' }

  constructor(
    name: string,
    ctx: HttpContext,
    emitter: ConstructorParameters<typeof SessionGuard<false, UserProvider>>[3],
    provider: UserProvider,
    app: ApplicationService
  ) {
    const verifiedProvider = {
      [symbols.PROVIDER_REAL_USER]: provider[symbols.PROVIDER_REAL_USER],
      createUserForGuard: (user: RealUser<UserProvider>) => provider.createUserForGuard(user),
      /** @throws {AggregateError} If session verification and transaction cleanup fail. */
      findById: async (id: Parameters<UserProvider['findById']>[0]) => {
        const guardUser = await provider.findById(id)
        if (!guardUser) return null
        const user = guardUser.getOriginal()
        if (!(await this.#verifySession((user as { id: UserId }).id))) return null
        return { getId: () => guardUser.getId(), getOriginal: () => user }
      },
    }
    super(name, ctx, { useRememberMeTokens: false }, emitter, verifiedProvider as UserProvider)
    this.#name = name
    this.#ctx = ctx
    this.#provider = provider
    this.#app = app
  }

  #createManagedGuard() {
    return createSessionGuard({
      strategy: 'session',
      name: this.#name,
      loadUser: async () => ({
        findOrFail: async (id: UserId) => {
          const user = await this.#provider.findById(id)
          if (!user) throw new E_ACCOUNT_KIT_INVALID_SESSION()
          return user.getOriginal()
        },
      }),
    })
  }

  /** @throws {AggregateError} If verification and transaction cleanup fail. */
  async #verifySession(userId: UserId): Promise<boolean> {
    // The base guard verifies the session middleware before it calls the user provider.
    const { session } = this.#ctx as HttpContext & { session: { get(key: string): unknown } }
    const stored = session.get(revisionKey)
    const handle = session.get(handleKey)
    try {
      if (stored !== undefined && typeof stored !== 'string')
        throw new E_ACCOUNT_KIT_INVALID_SESSION()
      if (handle !== undefined && typeof handle !== 'string')
        throw new E_ACCOUNT_KIT_INVALID_SESSION()
      const kit = await this.#app.container.make('account_kit.manager')
      const input = {
        userId,
        ...(stored === undefined ? {} : { revision: stored === '' ? null : stored }),
        ...(handle ? { sessionHandle: handle } : {}),
      }
      const account = await kit.authentication.current(input)
      if (this.#state.kind === 'authenticating') this.#state.verified = { kit, input, account }
    } catch (error) {
      if (!(error instanceof E_ACCOUNT_KIT_INVALID_SESSION)) throw error
      return false
    }
    return true
  }

  /**
   * Authenticates the session after verifying its credential revision and registry handle.
   * Concurrent callers share the same authentication attempt. Fails with `E_UNAUTHORIZED_ACCESS`.
   *
   * Each attempt runs `authentication.current`, one transaction that holds the account lock so a
   * concurrent credential change cannot race the revision check. On SQLite that lock is the
   * application-wide writer lock, so every authenticated request serialises with every Account Kit
   * write; do not run several processes on one SQLite file.
   *
   * @example
   * ```ts
   * const user = await guard.authenticate()
   * ```
   *
   * @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed.
   */
  authenticate(): Promise<RealUser<UserProvider>> {
    switch (this.#state.kind) {
      case 'authenticating':
        return this.#state.attempt
      case 'authenticated':
        return Promise.resolve(this.#state.user)
      case 'unauthenticated':
        // Both routes here clear `this.user`, so the base guard raises its own error.
        return Promise.resolve().then(() => this.getUserOrFail())
      case 'idle':
      case 'failed': {
        // Publish the attempt before the native guard emits its attempted event.
        const state = {
          kind: 'authenticating' as const,
          attempt: Promise.resolve().then(async () => {
            this.authenticationAttempted = false
            try {
              const user = await super.authenticate()
              this.#state = { kind: 'authenticated', user, verified: state.verified }
              return user
            } catch (error) {
              this.user = undefined
              this.isAuthenticated = false
              this.#state =
                error instanceof errors.E_UNAUTHORIZED_ACCESS
                  ? { kind: 'unauthenticated' }
                  : { kind: 'failed' }
              throw error
            }
          }),
          verified: undefined as NativeSessionVerification | undefined,
        }
        this.#state = state
        return state.attempt
      }
    }
  }

  [nativeSessionVerification](): NativeSessionVerification | undefined {
    return this.#state.kind === 'authenticated' ? this.#state.verified : undefined
  }

  /**
   * Account Kit sign-in must establish its credential revision and registry handle.
   *
   * @example
   * ```ts
   * await kit.authentication.login(input, guard.forRequest())
   * ```
   */
  async login(_user: RealUser<UserProvider>, _remember?: boolean): Promise<void> {
    throw new InvalidArgumentsException('Use Account Kit authentication to sign in')
  }

  /**
   * Account Kit sign-out must also end its credential and clear the session.
   *
   * @example
   * ```ts
   * await kit.authentication.revokeCredential(guard.forRequest(), undefined, await guard.current())
   * ```
   */
  async logout(): Promise<void> {
    throw new InvalidArgumentsException('Use Account Kit authentication to sign out')
  }

  async [establishNativeSession](
    user: RealUser<UserProvider>,
    stamp: string | null,
    handle?: string
  ): Promise<void> {
    if (this.#state.kind === 'authenticating') await this.#state.attempt.catch(() => {})
    const session = requireSession(this.#ctx, 'Account Kit authentication requires a session')
    session.put(revisionKey, stamp ?? '')
    if (handle) session.put(handleKey, handle)
    else session.forget(handleKey)
    this.#state = { kind: 'idle' }
    this.authenticationAttempted = false
    this.isAuthenticated = false
    this.user = undefined
    await super.login(user)
  }

  async [terminateNativeSession](): Promise<void> {
    if (this.#state.kind === 'authenticating') await this.#state.attempt.catch(() => {})
    await super.logout()
    this.#state = { kind: 'unauthenticated' }
  }

  /**
   * Creates a registry sign-in for `user`, with the `canAccess` checks of `authentication.login`
   * after its password check, and returns the session data for the test client.
   *
   * @example
   * ```ts
   * const { session } = await guard.authenticateAsClient(user)
   * ```
   *
   * @throws {AggregateError} If transaction or credential issuance work and cleanup both fail, or multiple credential cleanup steps fail.
   */
  async authenticateAsClient(user: RealUser<UserProvider>): Promise<AuthClientResponse> {
    const guardUser = await this.#provider.createUserForGuard(user)
    const userId = guardUser.getId() as UserId
    const config = await resolveAccountKitConfig(this.#app)
    if (!config) throw new RuntimeException('Account Kit is missing config/account_kit.ts')
    const deps = { config, db: await this.#app.container.make('lucid.db') }
    const auth = requireConfiguredGuard(deps.config, { strategy: 'session', name: this.#name })
    const verified = await transaction(deps.db, async (trx) => {
      await lockUser(trx, deps.config, userId)
      const account = await deps.config.users.findById(userId, trx)
      if (!account || !requireAccountAccessDecision(await auth.canAccess(account, trx)))
        throw new E_INVALID_CREDENTIALS()
      return {
        account: buildAccountProjection(account),
        revision: await revision(trx, deps.config, account.id),
      }
    })
    const session: Record<string, unknown> = {}
    const sessionKey = this.sessionKeyName
    await establishCredential(
      deps,
      auth,
      {
        strategy: 'session',
        name: this.#name,
        async establish(id, stamp, handle) {
          session[sessionKey] = id
          session[revisionKey] = stamp ?? ''
          if (handle) session[handleKey] = handle
        },
        async terminate() {},
      },
      verified,
      { rejected: () => new E_INVALID_CREDENTIALS(), cleanupFailed: 'Client sign-in failed' }
    )
    return { session }
  }

  /**
   * The verified sign-in for `authentication.current` / `withCurrent`; `ManagedGuard.current` without a context.
   *
   * @example
   * ```ts
   * const account = await kit.authentication.current(await guard.current())
   * ```
   *
   * @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed.
   */
  current(): Promise<CurrentAccountInput> {
    return this.#createManagedGuard().current(this.#ctx)
  }

  /**
   * The request adapter for `authentication.login` / `logout`; `ManagedGuard.forRequest` without a context.
   *
   * @example
   * ```ts
   * const current = await guard.current()
   * await kit.authentication.revokeCredential(guard.forRequest(), undefined, current)
   * ```
   */
  forRequest(): AuthenticationGuard<undefined> {
    return this.#createManagedGuard().forRequest(this.#ctx)
  }
}

/**
 * Configures an `AccountKitSessionGuard` in `config/auth.ts`, as `sessionGuard` does.
 *
 * @example
 * ```ts
 * import { accountKitSessionGuard } from '@kevinjohn/adonisjs-account-kit/auth'
 * import { defineConfig } from '@adonisjs/auth'
 * import { sessionUserProvider } from '@adonisjs/auth/session'
 *
 * export default defineConfig({
 *   default: 'web',
 *   guards: {
 *     web: accountKitSessionGuard({
 *       provider: sessionUserProvider({ model: () => import('#models/user') }),
 *     }),
 *   },
 * })
 * ```
 */
export function accountKitSessionGuard<
  UserProvider extends SessionUserProviderContract<unknown>,
>(config: {
  provider: UserProvider | ConfigProvider<UserProvider>
}): GuardConfigProvider<(ctx: HttpContext) => AccountKitSessionGuard<UserProvider>> {
  return {
    async resolver(name, app) {
      const emitter = await app.container.make('emitter')
      const provider =
        'resolver' in config.provider ? await config.provider.resolver(app) : config.provider
      return (ctx) => new AccountKitSessionGuard(name, ctx, emitter as never, provider, app)
    },
  }
}
