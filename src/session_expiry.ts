import { DateTime } from 'luxon'
import { expiresAt } from './ttl.ts'
import { readTimestamp } from './timestamps.ts'
import type { SessionManagementConfig } from './types_configuration.ts'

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

/** The latest timestamp that is already past `expiry`, for a SQL predicate. */
export function sessionExpiryCutoff(now: DateTime, expiry: string | number): DateTime {
  return now.minus(expiresAt(now, expiry).diff(now))
}

/**
 * The effective deadline for a stored browser sign-in under the current policy: the earlier of its
 * stored `expires_at` and `last_seen_at + idleExpiry`, then clamped by `created_at + absoluteExpiry`.
 */
export function effectiveSessionExpiry(
  row: { expires_at: unknown; created_at: unknown; last_seen_at: unknown },
  policy?: SessionManagementConfig
): DateTime {
  const stored = readTimestamp(row.expires_at)!
  const idleDeadline =
    policy?.idleExpiry === undefined
      ? stored
      : DateTime.min(stored, expiresAt(readTimestamp(row.last_seen_at)!, policy.idleExpiry))
  return clampSessionExpiry(idleDeadline, readTimestamp(row.created_at)!, policy?.absoluteExpiry)
}

export function readSessionExpiry(
  row: { expires_at: unknown; created_at: unknown; last_seen_at: unknown },
  policy?: SessionManagementConfig
): string {
  return effectiveSessionExpiry(row, policy).toISO()!
}
