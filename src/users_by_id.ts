// Batch account lookup shared by the maintained users adapters.
import type { AccountUser, UserId } from './types.ts'

/** Ids bound per query, well under every engine's parameter limit. */
const batchSize = 500

/** An integer that every driver returns exactly as written; 15 digits is always a safe number. */
const plainInteger = /^(?:0|-?[1-9]\d{0,14})$/

/**
 * Query distinct ids in batches and key each account by the id the caller passed. Ids compare by
 * their string form, as PostgreSQL returns a bigint as a string. The database may also accept
 * another spelling, such as `007` or a UUID in the other case, and SQLite rounds integers past the
 * safe range, so every missing id that is not a plain integer is settled by `findById`.
 */
export async function findUsersByIds(
  ids: readonly UserId[],
  lookups: {
    findMany: (ids: UserId[]) => Promise<AccountUser[]>
    findById: (id: UserId) => Promise<AccountUser | null>
  }
): Promise<Map<UserId, AccountUser>> {
  const distinct = [...new Set(ids)]
  const stored = new Map<string, AccountUser>()
  for (let start = 0; start < distinct.length; start += batchSize)
    for (const user of await lookups.findMany(distinct.slice(start, start + batchSize)))
      // A rounded id would name another row.
      if (typeof user.id === 'string' || Number.isSafeInteger(user.id))
        stored.set(String(user.id), user)

  const found = new Map<UserId, AccountUser>()
  for (const id of distinct) {
    const key = String(id)
    const user = stored.get(key) ?? (plainInteger.test(key) ? null : await lookups.findById(id))
    if (user) found.set(id, user)
  }
  return found
}
