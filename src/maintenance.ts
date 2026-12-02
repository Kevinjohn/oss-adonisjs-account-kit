import { DateTime } from 'luxon'
import type { PruneInput, PruneCounts } from './types_maintenance.ts'
import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import { expiresAt } from './ttl.ts'
import { defaultEmailVerificationTtl } from './config_ttl.ts'
import { sqlTimestamp } from './timestamps.ts'
import type { Database } from '@adonisjs/lucid/database'
import { countDeletedRowsFromResult } from './consume_rows.ts'
import { packageTables, type PackageTable } from './package_tables.ts'

const TABLES: Array<[keyof PruneCounts, PackageTable]> = [
  ['recovery', packageTables.passwordResetTokens],
  ['invitations', packageTables.accountInvitations],
  ['emailVerifications', packageTables.emailVerificationTokens],
  ['socialTransactions', packageTables.socialTransactions],
  ['socialSensitiveProofs', packageTables.socialSensitiveProofs],
  ['socialHandoffCodes', packageTables.socialHandoffCodes],
  ['loginLinks', packageTables.loginLinkTokens],
  ['sessions', packageTables.accountSessions],
  ['socialIdentities', packageTables.socialIdentities],
]

/**
 * Remove expired rows in small batches, rechecking expiry before each deletion.
 *
 * @example
 * ```ts
 * await pruneExpired(db, { dryRun: true }, '90d')
 * ```
 */
export async function pruneExpired(
  db: Database,
  input: PruneInput = {},
  absoluteExpiry?: string | number
): Promise<PruneCounts> {
  const { counts } = await pruneExpiredWithScanStatus(db, input, absoluteExpiry)
  return counts
}

/** Track whether each table was fully scanned within the shared batch budget. */
export async function pruneExpiredWithScanStatus(
  db: Database,
  input: PruneInput,
  absoluteExpiry?: string | number
) {
  const batchSize = input.batchSize ?? 100
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 1000)
    throw new InvalidArgumentsException('batchSize must be an integer from 1 to 1000')
  const maxBatches = input.maxBatches ?? 100
  if (!Number.isSafeInteger(maxBatches) || maxBatches < 1 || maxBatches > 1000)
    throw new InvalidArgumentsException('maxBatches must be an integer from 1 to 1000')
  const now = DateTime.utc()
  const cutoff = sqlTimestamp(db, now)
  // Social signup provisions its activation proof after the identity transaction commits.
  const pendingIdentityCutoff = sqlTimestamp(
    db,
    now.minus(expiresAt(now, defaultEmailVerificationTtl).diff(now))
  )
  const createdCutoff =
    absoluteExpiry === undefined
      ? undefined
      : sqlTimestamp(db, now.minus(expiresAt(now, absoluteExpiry).diff(now)))
  function selectExpiredRows(table: PackageTable) {
    const rows = db.from(table)
    if (table === packageTables.socialIdentities)
      return rows
        .whereNull('confirmed_at')
        .where('updated_at', '<=', pendingIdentityCutoff)
        .whereNotExists((proof) =>
          proof
            .from(packageTables.emailVerificationTokens)
            .whereColumn('email_verification_tokens.tokenable_id', 'social_identities.user_id')
            .where('purpose', 'activation')
            .where('expires_at', '>', cutoff)
        )
    if (table !== packageTables.accountSessions || createdCutoff === undefined)
      return rows.where('expires_at', '<=', cutoff)
    return rows.where((query) =>
      query.where('expires_at', '<=', cutoff).orWhere('created_at', '<=', createdCutoff)
    )
  }
  const counts = Object.fromEntries(TABLES.map(([key]) => [key, 0])) as unknown as PruneCounts
  const cursorsByTable = new Map<PackageTable, number>()
  const done = new Set<PackageTable>()
  for (let batch = 0; batch < maxBatches && done.size < TABLES.length;) {
    for (const [key, table] of TABLES) {
      if (done.has(table) || batch >= maxBatches) continue
      const selected = await selectExpiredRows(table)
        .select('id')
        .where('id', '>', cursorsByTable.get(table) ?? 0)
        .orderBy('id', 'asc')
        .limit(batchSize)
      if (selected.length === 0) {
        done.add(table)
        continue
      }
      batch++
      const ids = selected.map((row) => row.id as number)
      cursorsByTable.set(table, ids[ids.length - 1])
      if (input.dryRun) {
        const [{ total }] = await selectExpiredRows(table).whereIn('id', ids).count('* as total')
        counts[key] += Number(total)
      } else {
        counts[key] += countDeletedRowsFromResult(
          await selectExpiredRows(table).whereIn('id', ids).delete()
        )
      }
      if (selected.length < batchSize) done.add(table)
    }
  }
  const scans = TABLES.map(([key, table]) => ({
    key,
    status: done.has(table) ? 'complete' : cursorsByTable.has(table) ? 'partial' : 'unvisited',
  }))
  return { counts, scans }
}

export type { PruneInput, PruneCounts } from './types_maintenance.ts'
