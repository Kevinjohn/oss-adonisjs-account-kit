// Credential revision: reading and advancing `credentials_changed_at`, and the credential-change transition.
import { accessTokenOwner } from './access_token_owner.ts'
import { DateTime } from 'luxon'
import { requireUserMetadata } from './db.ts'
import { countDeletedRowsFromResult } from './consume_rows.ts'
import { clearSocialPending } from './credential_cleanup.ts'
import { sessionTable } from './session_tracking.ts'
import { E_INVALID_CREDENTIALS } from './errors.ts'
import type { AccountUser, ChangePasswordInput, ResolvedConfig, Trx, UserId } from './types.ts'
import { hashToken } from './tokens.ts'
import { readIsoTimestamp } from './timestamps.ts'
import { isSQLiteDialect } from './transaction.ts'

export async function revision(
  trx: Trx,
  config: ResolvedConfig,
  userId: UserId
): Promise<string | null> {
  const metadata = await requireUserMetadata(config)
  const table = metadata.table
  const row = await trx.from(table).select('credentials_changed_at').where('id', userId).first()
  if (!row) throw new E_INVALID_CREDENTIALS()
  return readIsoTimestamp(row.credentials_changed_at)
}

/** The caller's own sign-in that a self-service password change keeps. */
export type KeptCredential = ChangePasswordInput['keepCurrent']

/**
 * Advance the revision under the account lock, even across changes in the same clock tick. A
 * column without fractional seconds can store the same value twice, so the stored value is read
 * back and moved a whole second past the previous one when it did not advance.
 */
async function writeCredentialRevision(
  trx: Trx,
  config: ResolvedConfig,
  userId: UserId
): Promise<void> {
  const metadata = await requireUserMetadata(config)
  const table = metadata.table
  const previous = await revision(trx, config, userId)
  const previousMs = previous ? Date.parse(previous) : null
  // The SQLite and MySQL dialect formats drop milliseconds, which the revision needs.
  const format =
    isSQLiteDialect(trx.dialect.name) || trx.dialect.name === 'mysql'
      ? 'yyyy-MM-dd HH:mm:ss.SSS'
      : trx.dialect.dateTimeFormat
  const write = (ms: number) =>
    trx
      .from(table)
      .where('id', userId)
      .update({ credentials_changed_at: DateTime.fromMillis(ms, { zone: 'utc' }).toFormat(format) })
  await write(Math.max(Date.now(), previousMs === null ? 0 : previousMs + 1))
  if (previousMs === null) return
  const stored = await revision(trx, config, userId)
  if (stored === null || Date.parse(stored) <= previousMs) await write(previousMs + 1000)
}

/** Advance the revision and return the active strategy's count of sign-ins revoked. */
export async function advanceCredentialRevision(
  trx: Trx,
  config: ResolvedConfig,
  userId: UserId,
  keep?: KeptCredential
): Promise<number> {
  await writeCredentialRevision(trx, config, userId)
  const auth = config.authentication
  if (!auth) return 0
  let deletedAccessTokens = 0
  if (auth.strategy === 'access_tokens') {
    const tokens = trx.from(auth.tokenTable).where(accessTokenOwner(auth, userId))
    if (keep?.tokenId !== undefined) tokens.whereNot('id', keep.tokenId)
    deletedAccessTokens = countDeletedRowsFromResult(await tokens.delete())
  }
  // The registry table is installed for every application, so sessions end even while
  // sessionManagement is off or after switching to access tokens.
  const sessions = trx.from(sessionTable).where('user_id', userId)
  if (keep?.sessionHandle !== undefined)
    sessions.whereNot('handle_hash', hashToken(keep.sessionHandle))
  const deletedSessions = countDeletedRowsFromResult(await sessions.delete())
  return auth.strategy === 'access_tokens' ? deletedAccessTokens : deletedSessions
}

export async function invalidateChangedCredentials(
  trx: Trx,
  config: ResolvedConfig,
  user: AccountUser,
  context: Parameters<NonNullable<ResolvedConfig['onCredentialsChangedTransaction']>>[1],
  keep?: KeptCredential
): Promise<number> {
  // Social proofs and callbacks also outlive configuration changes unless deleted here.
  await clearSocialPending(trx, user.id, config.enabled.includes('socialAuthentication'))
  // The table is installed for every application, so links die even while the capability is off.
  await trx.from('login_link_tokens').where('tokenable_id', user.id).delete()
  const revokedCount = config.authentication
    ? await advanceCredentialRevision(trx, config, user.id, keep)
    : 0
  await config.onCredentialsChangedTransaction?.(user, context, trx)
  return revokedCount
}
