// Batch account lookup shared by the maintained users adapters.
import type { AccountUser, UserId } from './types.ts'

/** Ids bound per query, well under every engine's parameter limit. */
const batchSize = 500

/** A plain integer or lower-case UUID: a database returns these ids as the caller wrote them. */
const canonicalId = /^(?:0|-?[1-9]\d*|[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})$/

/**
 * Query distinct ids in batches and key each account by the id the caller passed. Ids compare by
 * their string form, as PostgreSQL returns a bigint as a string. The database may also accept
 * another spelling, such as `007` or an upper-case UUID, so a missing id that is not in a
 * canonical form is settled by `findById`.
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
      stored.set(String(user.id), user)

  const found = new Map<UserId, AccountUser>()
  for (const id of distinct) {
    const key = String(id)
    const user = stored.get(key) ?? (canonicalId.test(key) ? null : await lookups.findById(id))
    if (user) found.set(id, user)
  }
  return found
}
