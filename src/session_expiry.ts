import { DateTime } from 'luxon'
import { expiresAt } from './ttl.ts'
import { readTimestamp } from './timestamps.ts'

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

/** The latest creation time that is already past its absolute deadline, for a SQL predicate. */
export function sessionCreationCutoff(now: DateTime, absoluteExpiry: string | number): DateTime {
  return now.minus(expiresAt(now, absoluteExpiry).diff(now))
}

export function readSessionExpiry(
  row: { expires_at: unknown; created_at: unknown },
  absoluteExpiry?: string | number
): string {
  return clampSessionExpiry(
    readTimestamp(row.expires_at)!,
    readTimestamp(row.created_at)!,
    absoluteExpiry
  ).toISO()!
}
