import { isCommittedFailure } from './errors.ts'

/**
 * The credential revision a password change committed before a follow-up failed, read from the
 * `E_ACCOUNT_KIT_DELIVERY` or `E_ACCOUNT_KIT_POST_COMMIT` it threw; `undefined` for any other error. Store it where
 * the guard reads the revision, as with the value `changePassword` returns, so the session that
 * changed the password stays signed in.
 *
 * @example
 * ```ts
 * import { passwordChangeRevision } from '@kevinjohn/adonisjs-account-kit'
 *
 * const revision = passwordChangeRevision(error)
 * if (revision !== undefined) await sessionGuard.refresh?.(revision)
 * ```
 */
export function passwordChangeRevision(error: unknown): string | null | undefined {
  if (isCommittedFailure(error) && error.outcome?.kind === 'password_change')
    return error.outcome.revision
}
