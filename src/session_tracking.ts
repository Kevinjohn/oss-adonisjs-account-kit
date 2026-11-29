// Session sign-in registry: one row per signed-in browser session, keyed by a hashed handle.
import { DateTime } from 'luxon'
import { E_ACCOUNT_KIT_INVALID_SESSION } from './errors.ts'
import { generateToken, hashToken } from './tokens.ts'
import { expiresAt } from './ttl.ts'
import type { ResolvedConfig, Trx, UserId } from './types.ts'
import { readIsoTimestamp, readTimestamp, sqlTimestamp } from './timestamps.ts'

export const sessionTable = 'account_sessions'

/** Seen sign-ins are refreshed at most this often, so idle expiry must be longer. */
export const sessionTouchIntervalMs = 5 * 60 * 1000

/** Session guards record each sign-in only while `sessionManagement` is enabled. */
export function isSessionTrackingEnabled(config: ResolvedConfig): boolean {
  return (
    config.enabled.includes('sessionManagement') && config.authentication?.strategy === 'session'
  )
}

export function generateSessionHandle(): string {
  return generateToken(32)
}

/** A browser sign-in expires at the earlier of its idle and configured absolute deadlines. */
export function clampSessionExpiry(
  idleDeadline: DateTime,
  createdAt: DateTime,
  absoluteExpiry?: string | number
): DateTime {
  return absoluteExpiry === undefined
    ? idleDeadline
    : DateTime.min(idleDeadline, expiresAt(createdAt, absoluteExpiry))
}

export async function recordSession(
  trx: Trx,
  config: ResolvedConfig,
  userId: UserId,
  handle: string,
  label: string | null
): Promise<void> {
  const now = DateTime.utc()
  await trx.table(sessionTable).insert({
    user_id: userId,
    handle_hash: hashToken(handle),
    label,
    created_at: sqlTimestamp(trx, now),
    last_seen_at: sqlTimestamp(trx, now),
    expires_at: sqlTimestamp(
      trx,
      clampSessionExpiry(
        expiresAt(now, config.sessionManagement.idleExpiry),
        now,
        config.sessionManagement.absoluteExpiry
      )
    ),
  })
}

export interface LiveSession {
  id: number
  createdAt: DateTime
  lastSeenAt: string
}

/** Require an unexpired registry row for this user and handle. A missing handle fails closed. */
export async function requireLiveSession(
  trx: Trx,
  userId: UserId,
  handle: string | undefined,
  absoluteExpiry?: string | number
): Promise<LiveSession> {
  if (typeof handle !== 'string' || handle === '') throw new E_ACCOUNT_KIT_INVALID_SESSION()
  const row = await trx
    .from(sessionTable)
    .select('id', 'user_id', 'created_at', 'last_seen_at', 'expires_at')
    .where('handle_hash', hashToken(handle))
    .first()
  if (!row || String(row.user_id) !== String(userId)) throw new E_ACCOUNT_KIT_INVALID_SESSION()
  const createdAt = readTimestamp(row.created_at)!
  const deadline = clampSessionExpiry(readTimestamp(row.expires_at)!, createdAt, absoluteExpiry)
  if (deadline <= DateTime.utc()) throw new E_ACCOUNT_KIT_INVALID_SESSION()
  return { id: row.id as number, createdAt, lastSeenAt: readIsoTimestamp(row.last_seen_at)! }
}

/**
 * Extend a sign-in after credential and canAccess checks pass, at most once per touch interval.
 * Later active-account or application gates may still deny access after this transaction commits.
 */
export async function touchSession(
  trx: Trx,
  config: ResolvedConfig,
  session: LiveSession
): Promise<void> {
  const now = DateTime.utc()
  if (now.toMillis() - Date.parse(session.lastSeenAt) < sessionTouchIntervalMs) return
  await trx
    .from(sessionTable)
    .where('id', session.id)
    .update({
      last_seen_at: sqlTimestamp(trx, now),
      expires_at: sqlTimestamp(
        trx,
        clampSessionExpiry(
          expiresAt(now, config.sessionManagement.idleExpiry),
          session.createdAt,
          config.sessionManagement.absoluteExpiry
        )
      ),
    })
}
