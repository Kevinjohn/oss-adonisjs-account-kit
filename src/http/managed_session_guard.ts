import type { HttpContext } from '@adonisjs/core/http'
import { E_ACCOUNT_KIT_INVALID_SESSION } from '../errors.ts'
import type { AccountKit } from '../account_kit.ts'
import type { CurrentAccount, CurrentAccountInput } from '../types.ts'
import { nativeSessionVerification } from './native_session_contract.ts'
import type { ManagedGuard } from './managed_types.ts'
import type { ManagedSessionGuardOptions, ManagedUser } from './guard.ts'
import { assertManagedSessionStore } from './session_store_protection.ts'
import { markAuthenticated } from './authenticator_mark.ts'
import {
  ManagedSessionRequestGuard,
  handleKey,
  revisionKey,
  type SessionContext,
} from './managed_session_request_guard.ts'

function requireManagedUser(value: unknown): ManagedUser {
  if (!value || typeof value !== 'object') throw new E_ACCOUNT_KIT_INVALID_SESSION()
  const id = (value as { id?: unknown }).id
  if (typeof id !== 'number' && typeof id !== 'string') throw new E_ACCOUNT_KIT_INVALID_SESSION()
  return value as ManagedUser
}
/**
 * Authenticate the native guard, mapping `E_UNAUTHORIZED_ACCESS` to an invalid session.
 *
 * @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed.
 */
async function authenticate<User>(guard: { authenticate(): Promise<User> }): Promise<User> {
  try {
    return await guard.authenticate()
  } catch (error) {
    if (
      error &&
      typeof error === 'object' &&
      'code' in error &&
      error.code === 'E_UNAUTHORIZED_ACCESS'
    )
      throw new E_ACCOUNT_KIT_INVALID_SESSION()
    throw error
  }
}
/** Whether the session still carries sign-in state that logout needs to clear. */
export function hasManagedSession(context: HttpContext, name: string): boolean {
  const { session, auth } = context as SessionContext<unknown>
  if (!session) return false
  if (session.get(handleKey) !== undefined || session.get(revisionKey) !== undefined) return true
  const guard = auth?.use(name)
  return (
    !!guard &&
    'sessionKeyName' in guard &&
    typeof guard.sessionKeyName === 'string' &&
    Boolean(session.get(guard.sessionKeyName))
  )
}

export function createSessionGuard<User>(
  options: ManagedSessionGuardOptions<User>
): ManagedGuard<undefined> {
  return new ManagedSessionGuard(options)
}

/**
 * Reuse a native verification made during this call by the same Account Kit instance.
 *
 * @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed.
 */
export async function resolveManagedCurrent<Credential>(
  guard: ManagedGuard<Credential>,
  context: HttpContext,
  kit: AccountKit
): Promise<{ input: CurrentAccountInput; account?: CurrentAccount }> {
  return guard instanceof ManagedSessionGuard
    ? guard.currentWithAccount(context, kit)
    : { input: await guard.current(context) }
}

class ManagedSessionGuard<User> implements ManagedGuard<undefined> {
  #options: ManagedSessionGuardOptions<User>

  strategy = 'session' as const
  name: string

  constructor(options: ManagedSessionGuardOptions<User>) {
    this.#options = options
    this.name = options.name
  }

  /** @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed. */
  #readCurrent: ManagedGuard<undefined>['current'] = async (context) => {
    const ctx = context as SessionContext<User>
    assertManagedSessionStore(ctx)
    const guard = ctx.auth.use(this.#options.name)
    return this.#readSession(ctx, guard)
  }

  current = this.#readCurrent

  /** @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed. */
  async currentWithAccount(context: HttpContext, kit: AccountKit) {
    if (this.current !== this.#readCurrent) return { input: await this.current(context) }
    const ctx = context as SessionContext<User>
    assertManagedSessionStore(ctx)
    const guard = ctx.auth.use(this.#options.name)
    const previous = guard[nativeSessionVerification]?.()
    const input = await this.#readSession(ctx, guard)
    const verified = guard[nativeSessionVerification]?.()
    if (
      verified &&
      verified !== previous &&
      verified.kit === kit &&
      verified.input.userId === input.userId &&
      verified.input.revision === input.revision &&
      verified.input.sessionHandle === input.sessionHandle
    )
      return { input, account: verified.account }
    return { input }
  }

  /** @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed. */
  async #readSession(
    ctx: SessionContext<User>,
    guard: ReturnType<SessionContext<User>['auth']['use']>
  ) {
    const user = await authenticate(guard)
    await markAuthenticated(ctx.auth, this.#options.name)
    const stored = ctx.session.get(revisionKey)
    if (stored !== undefined && typeof stored !== 'string')
      throw new E_ACCOUNT_KIT_INVALID_SESSION()
    const handle = ctx.session.get(handleKey)
    if (handle !== undefined && typeof handle !== 'string')
      throw new E_ACCOUNT_KIT_INVALID_SESSION()
    return {
      userId: requireManagedUser(user).id,
      ...(stored === undefined ? {} : { revision: stored === '' ? null : stored }),
      ...(handle ? { sessionHandle: handle } : {}),
    }
  }

  forRequest: ManagedGuard<undefined>['forRequest'] = (context) => {
    const ctx = context as SessionContext<User>
    assertManagedSessionStore(ctx)
    return new ManagedSessionRequestGuard(this.#options, ctx)
  }
}
