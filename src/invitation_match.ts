// Consumes the pending invitations for an address core has just confirmed, as the emailed link would.
import { DateTime } from 'luxon'
import { consumeRows } from './consume_rows.ts'
import { createLifecycleEffect, type PostCommitEffect } from './effects.ts'
import { normalizeEmail } from './email.ts'
import { E_ACCOUNT_KIT_INVALID_TOKEN } from './errors.ts'
import { toInvitation, type InvitationDatabaseRow } from './invitation_rows.ts'
import { compareScopes } from './invitation_scope.ts'
import { sqlTimestamp } from './timestamps.ts'
import { lockUsers, type UsersStorage } from './user_lock.ts'
import type { AccountUser, ResolvedConfig, Trx, UserId } from './types.ts'

/**
 * Run `onInvitationAccepted(user, invitation, trx)` once per consumed row, in ascending `scope`
 * order, and return the invitation ids in that order. A throwing callback fails the whole
 * acceptance.
 */
export async function applyInvitations(
  config: Pick<ResolvedConfig, 'onInvitationAccepted'>,
  trx: Trx,
  user: AccountUser,
  rows: InvitationDatabaseRow[]
): Promise<number[]> {
  const ordered = [...rows].sort(compareScopes)
  for (const row of ordered) await config.onInvitationAccepted(user, toInvitation(row), trx)
  return ordered.map((row) => row.id)
}

/**
 * Lock the inviters of the live invitations for `email`, together with `userId` when the account
 * exists. Call it before the acceptance locks the account or an invitation: resend, revoke and
 * account deletion lock a user before an invitation, so an acceptance must too. Its hook can then
 * lock an inviter again without waiting.
 */
export async function lockInviters(
  trx: Trx,
  config: UsersStorage & Pick<ResolvedConfig, 'enabled'>,
  email: string,
  userId?: UserId
): Promise<void> {
  const ids = userId === undefined ? [] : [userId]
  if (config.enabled.includes('invitations')) {
    const pending: Array<{ inviter_id: UserId }> = await trx
      .from('account_invitations')
      .select('inviter_id')
      .where('email', normalizeEmail(email))
      .where('expires_at', '>', sqlTimestamp(trx, DateTime.utc()))
      .whereNotNull('inviter_id')
    ids.push(...pending.map((row) => row.inviter_id))
  }
  await lockUsers(trx, config, ids)
}

/** `lockInviters` for the account and address of a one-use proof, before it is consumed. */
export async function lockProofInviters(
  trx: Trx,
  config: UsersStorage & Pick<ResolvedConfig, 'enabled'>,
  table: 'email_verification_tokens' | 'password_reset_tokens',
  tokenHash: string
): Promise<void> {
  const proof = await trx
    .from(table)
    .select('tokenable_id', 'email')
    .where('hash', tokenHash)
    .first()
  if (proof) await lockInviters(trx, config, proof.email, proof.tokenable_id)
}

/**
 * When `user.email` holds unused, unexpired invitations, delete them all and run
 * `onInvitationAccepted` for each inside `trx`, and return their ids; otherwise return an empty
 * list and change nothing. Call it only where core has just confirmed control of the address: a
 * new social account with a provider-verified address, account activation, and a password reset
 * that confirms a never-confirmed account.
 */
export async function matchInvitation(
  config: Pick<ResolvedConfig, 'enabled' | 'users' | 'onInvitationAccepted'>,
  trx: Trx,
  user: AccountUser,
  now: DateTime
): Promise<number[]> {
  if (!config.enabled.includes('invitations')) return []
  const rows = await consumeRows<InvitationDatabaseRow>(
    trx,
    'account_invitations',
    { email: normalizeEmail(user.email) },
    sqlTimestamp(trx, now)
  )
  if (rows.length === 0) return []
  const accepted = await config.users.findById(user.id, trx)
  if (!accepted) throw new E_ACCOUNT_KIT_INVALID_TOKEN()
  return applyInvitations(config, trx, accepted, rows)
}

/** One `invitation.accepted` lifecycle effect per accepted invitation, in acceptance order. */
export function emitInvitationAccepted(
  config: Pick<ResolvedConfig, 'onLifecycleNotification'>,
  invitationIds: number[],
  userId: UserId,
  operationId: string
): PostCommitEffect[] {
  return invitationIds.map((invitationId) =>
    createLifecycleEffect(config, {
      type: 'invitation.accepted',
      invitationId,
      userId,
      operationId,
    })
  )
}
