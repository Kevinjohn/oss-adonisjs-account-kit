// Issues a guard credential after a verified sign-in and re-checks the account under its lock.
import { requireAccountAccessDecision } from './account_access_decision.ts'
import { revision } from './credential_revision.ts'
import { lockUser, transaction } from './db.ts'
import {
  generateSessionHandle,
  recordSession,
  isSessionTrackingEnabled,
  sessionTable,
} from './session_tracking.ts'
import { hashToken } from './tokens.ts'
import type {
  AccountUser,
  AuthenticationGuard,
  CurrentAccount,
  ResolvedAuthenticationConfig,
  Trx,
} from './types.ts'
import type { ServiceDependencies } from './service_dependencies.ts'

export interface IssuanceOptions {
  /** Untrusted display text for the sign-in list; truncated to 255 characters. */
  label?: string
  /** Extra checks for this sign-in method, run under the post-issuance lock. */
  stillValid?(trx: Trx, user: AccountUser): Promise<boolean>
  /** The error a failed re-check throws. */
  rejected(): Error
  /** Message for the AggregateError when a cleanup step also fails. */
  cleanupFailed: string
}

/**
 * Establish the credential for an account whose sign-in was verified at `verified.revision`.
 * AdonisJS token issuance and session writes do not share the package transaction, so a
 * post-issuance lock closes the gap before the credential is returned. Session guards with
 * `sessionManagement` receive a fresh handle; only its hash is stored, in that same transaction.
 * A failure attempts to terminate the credential and, separately, to delete the sign-in row this
 * session replaced. If either cleanup also fails, the errors are reported after the original one
 * and the credential may remain active.
 *
 * @throws {AggregateError} If issuance and a cleanup step both fail.
 */
export async function establishCredential<Credential>(
  deps: Pick<ServiceDependencies, 'config' | 'db'>,
  auth: ResolvedAuthenticationConfig,
  guard: AuthenticationGuard<Credential>,
  verified: { account: CurrentAccount; revision: string | null },
  options: IssuanceOptions
): Promise<Credential> {
  const label = options.label?.slice(0, 255) || null
  const handle = isSessionTrackingEnabled(deps.config) ? generateSessionHandle() : undefined
  const replaced = handle && guard.strategy === 'session' ? guard.previousHandle?.() : undefined
  let credential: Credential | undefined
  try {
    if (guard.strategy === 'session')
      credential = handle
        ? await guard.establish(verified.account.id, verified.revision, handle)
        : await guard.establish(verified.account.id, verified.revision)
    else
      credential = label
        ? await guard.establish(verified.account.id, auth.tokenAbilities, auth.tokenExpiresIn, {
            name: label,
          })
        : await guard.establish(verified.account.id, auth.tokenAbilities, auth.tokenExpiresIn)
    await transaction(deps.db, async (trx) => {
      await lockUser(trx, deps.config, verified.account.id)
      const user = await deps.config.users.findById(verified.account.id, trx)
      if (
        !user ||
        (await revision(trx, deps.config, user.id)) !== verified.revision ||
        (options.stillValid && !(await options.stillValid(trx, user))) ||
        !requireAccountAccessDecision(await auth.canAccess(user, trx))
      )
        throw options.rejected()
      if (handle) await recordSession(trx, deps.config, user.id, handle, label)
      if (replaced) await trx.from(sessionTable).where('handle_hash', hashToken(replaced)).delete()
    })
    return credential
  } catch (error) {
    // With no token, `terminate()` would revoke the one that authenticated this request.
    if (guard.strategy === 'access_tokens' && credential === undefined) throw error
    const cleanupErrors: unknown[] = []
    try {
      await guard.terminate(credential)
    } catch (cleanupError) {
      cleanupErrors.push(cleanupError)
    }
    // The browser no longer carries the replaced handle, so its row would stay listed forever.
    if (replaced)
      try {
        await transaction(deps.db, async (trx) => {
          await trx.from(sessionTable).where('handle_hash', hashToken(replaced)).delete()
        })
      } catch (cleanupError) {
        cleanupErrors.push(cleanupError)
      }
    if (cleanupErrors.length > 0)
      throw new AggregateError([error, ...cleanupErrors], options.cleanupFailed)
    throw error
  }
}
