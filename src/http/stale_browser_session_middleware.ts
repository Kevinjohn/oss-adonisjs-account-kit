import { RuntimeException } from '@adonisjs/core/exceptions'
import type { HttpContext } from '@adonisjs/core/http'
import app from '@adonisjs/core/services/app'
import type { NextFn } from '@adonisjs/core/types/http'
import { AccountKitSessionGuard } from '../auth/session_guard.ts'
import { resolveAccountKitConfig } from '../config_resolution.ts'
import { requireSession } from './session_access.ts'

type AuthContext = HttpContext & { auth?: { use(name: string): unknown } }

/**
 * Ends the browser session when the configured `accountKitSessionGuard` rejects its sign-in, so a
 * revoked, expired or replaced sign-in does not stay in the cookie. Mount it with `router.use`
 * after `initialize_auth_middleware`; Account Kit does not register it. Every request with a
 * signed-in session runs `guard.check()`, which on SQLite takes the writer lock, as
 * `authenticate()` does; later auth checks on the same request reuse that verdict.
 *
 * @example
 * ```ts
 * router.use([
 *   () => import('@adonisjs/session/session_middleware'),
 *   () => import('@adonisjs/auth/initialize_auth_middleware'),
 *   () => import('@kevinjohn/adonisjs-account-kit/middleware/stale_browser_session'),
 * ])
 * ```
 */
export default class StaleBrowserSessionMiddleware {
  /**
   * @example
   * ```ts
   * return middleware.handle(ctx, next)
   * ```
   *
   * @throws {RuntimeException} If Account Kit authentication does not use an `accountKitSessionGuard`.
   * @throws {AggregateError} If sign-in deletion and transaction cleanup fail before a commit is confirmed.
   * @throws {InvalidArgumentsException} If session middleware is not mounted before this middleware.
   */
  async handle(ctx: HttpContext, next: NextFn) {
    const config = await resolveAccountKitConfig(app)
    const auth = config?.authentication
    const guard = auth?.strategy === 'session' ? (ctx as AuthContext).auth?.use(auth.guard) : null
    if (!(guard instanceof AccountKitSessionGuard))
      throw new RuntimeException(
        'account_kit: StaleBrowserSessionMiddleware requires Account Kit authentication with an accountKitSessionGuard, mounted after initialize_auth_middleware'
      )
    const session = requireSession(ctx, 'StaleBrowserSessionMiddleware requires session middleware')
    const userId = session.get(guard.sessionKeyName)
    if (userId !== undefined && !(await guard.check())) {
      const adapter = guard.forRequest()
      // Not services/main, which keeps the kit of the first application booted (DECISIONS.md 5).
      const kit = await app.container.make('account_kit.manager')
      await kit.authentication.revokeCredential(
        adapter,
        undefined,
        typeof userId === 'number' || typeof userId === 'string'
          ? {
              userId,
              sessionHandle:
                adapter.strategy === 'session' ? adapter.previousHandle?.() : undefined,
            }
          : undefined
      )
    }
    return next()
  }
}
