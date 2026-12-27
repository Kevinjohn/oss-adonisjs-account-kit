import { sqlTimestamp } from './timestamps.ts'
import {
  clearRecoveryTokens,
  clearRetainedPendingSocialIdentities,
  clearSocialTransactions,
} from './credential_cleanup.ts'
import { DateTime } from 'luxon'
import {
  matchEmailVerificationProof,
  type EmailVerificationRow,
} from './email_verification_proof.ts'
import { consumeUserTokenHash } from './db.ts'
import { lockInviters, matchInvitation } from './invitation_match.ts'
import type { AccountUser, ResolvedConfig, UserId, Trx } from './types.ts'

/** Whether the activation proof matches the account's still-unconfirmed sign-in address. */
export function activationMatches(
  proof: Pick<EmailVerificationRow, 'purpose' | 'email' | 'current_email'>,
  user: AccountUser
): boolean {
  return matchEmailVerificationProof(proof, user)?.purpose === 'activation'
}

/** Lock the account and its inviters, then consume the activation proof. */
export async function consumeActivation(
  trx: Trx,
  config: ResolvedConfig,
  tokenHash: string
): Promise<AccountUser> {
  const { user } = await consumeUserTokenHash<EmailVerificationRow>(
    trx,
    config,
    'email_verification_tokens',
    tokenHash,
    activationMatches,
    (proof) => lockInviters(trx, config, proof.email, [proof.tokenable_id])
  )
  return user
}

/**
 * Shared activation effects; caller must hold the account lock and have consumed email proof.
 * Returns the id of the invitation the confirmed address consumed, if any.
 */
export async function activateClaim(
  trx: Trx,
  config: ResolvedConfig,
  user: AccountUser,
  confirmedSocialIdentityId?: number
): Promise<number[]> {
  const userId = user.id
  const now = DateTime.utc()
  await config.users.markEmailVerified(userId, now, trx)
  const invitationIds = await matchInvitation(config, trx, user, now)
  await clearRecoveryTokens(trx, userId, ['password_reset_tokens'])
  const socialEnabled = config.enabled.includes('socialAuthentication')
  const identitiesInUse = await clearRetainedPendingSocialIdentities(
    trx,
    userId,
    socialEnabled,
    confirmedSocialIdentityId
  )
  if (identitiesInUse && confirmedSocialIdentityId !== undefined) {
    const confirmedAt = sqlTimestamp(trx, now)
    await trx
      .from('social_identities')
      .where('user_id', userId)
      .where('id', confirmedSocialIdentityId)
      .whereNull('confirmed_at')
      .update({ confirmed_at: confirmedAt, updated_at: confirmedAt })
  }
  if (socialEnabled || (await trx.schema.hasTable('social_transactions')))
    await clearSocialTransactions(trx, userId)
  return invitationIds
}

/**
 * Consume email ownership proof for a social confirmation. The caller has locked the account and
 * its inviters. Only a matched provider can be confirmed.
 */
export async function completeActivationByHash(
  trx: Trx,
  config: ResolvedConfig,
  tokenHash: string,
  confirmedSocialIdentityId?: number
): Promise<{ userId: UserId; invitationIds: number[] }> {
  const { user } = await consumeUserTokenHash<EmailVerificationRow>(
    trx,
    config,
    'email_verification_tokens',
    tokenHash,
    activationMatches
  )
  const invitationIds = await activateClaim(trx, config, user, confirmedSocialIdentityId)
  return { userId: user.id, invitationIds }
}
