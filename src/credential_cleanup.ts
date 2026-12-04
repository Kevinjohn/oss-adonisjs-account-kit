// Deletes the recovery tokens and pending social state a credential change must invalidate.
import { accountAddressState } from './account_projection.ts'
import type { AccountUser, ResolvedConfig, Trx, UserId } from './types.ts'

type RecoveryTokenTable = 'password_reset_tokens' | 'email_verification_tokens'

/** Delete the user's outstanding recovery tokens, one table at a time in the order given. */
export async function clearRecoveryTokens(
  trx: Trx,
  userId: UserId,
  tables: RecoveryTokenTable[]
): Promise<void> {
  for (const table of tables) await trx.from(table).where('tokenable_id', userId).delete()
}

/**
 * Cancel a pending address change: clear the unconfirmed address and delete the user's address
 * proofs, keeping the activation proof of an account that has not confirmed its address.
 */
export async function cancelPendingAddressChange(
  trx: Trx,
  users: ResolvedConfig['users'],
  user: AccountUser,
  emailVerificationEnabled = true
): Promise<void> {
  const address = accountAddressState(user)
  if (address.kind === 'active_pending_email_change')
    await users.setUnverifiedEmail(user.id, null, trx)
  if (!emailVerificationEnabled && !(await trx.schema.hasTable('email_verification_tokens'))) return
  const verificationProofs = trx.from('email_verification_tokens').where('tokenable_id', user.id)
  if (address.kind === 'inactive_unclaimed' || address.kind === 'active_unconfirmed')
    verificationProofs.whereNot('purpose', 'activation')
  await verificationProofs.delete()
}

/** Delete the user's in-flight social callbacks. */
export async function clearSocialTransactions(trx: Trx, userId: UserId): Promise<void> {
  await trx.from('social_transactions').where('user_id', userId).delete()
}

/** Delete retained social state, including in applications that have disabled social sign-in. */
export async function clearSocialPending(
  trx: Trx,
  userId: UserId,
  socialEnabled: boolean
): Promise<void> {
  // Applications without social sign-in may omit these tables.
  if (socialEnabled || (await trx.schema.hasTable('social_sensitive_proofs')))
    await trx.from('social_sensitive_proofs').where('user_id', userId).delete()
  if (socialEnabled || (await trx.schema.hasTable('social_transactions')))
    await clearSocialTransactions(trx, userId)
  if (socialEnabled || (await trx.schema.hasTable('social_handoff_codes')))
    await trx.from('social_handoff_codes').where('user_id', userId).delete()
}

/**
 * Delete the user's unconfirmed social identities when social sign-in is enabled or its table
 * exists, so rows kept while it was disabled cannot block that provider later. Returns whether
 * the table was in use.
 */
export async function clearRetainedPendingSocialIdentities(
  trx: Trx,
  userId: UserId,
  socialEnabled: boolean,
  exceptId?: number
): Promise<boolean> {
  if (!socialEnabled && !(await trx.schema.hasTable('social_identities'))) return false
  await clearPendingSocialIdentities(trx, userId, exceptId)
  return true
}

/** Delete the user's unconfirmed social identities, keeping `exceptId` when given. */
async function clearPendingSocialIdentities(
  trx: Trx,
  userId: UserId,
  exceptId?: number
): Promise<void> {
  const pending = trx.from('social_identities').where('user_id', userId).whereNull('confirmed_at')
  if (exceptId !== undefined) pending.whereNot('id', exceptId)
  await pending.delete()
}
