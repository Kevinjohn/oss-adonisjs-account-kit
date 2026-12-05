import { DateTime } from 'luxon'
import type { PruneCounts, PruneInput, PruneResult, PruneTableScan } from './types_maintenance.ts'
import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import { sessionExpiryCutoff } from './session_expiry.ts'
import { sqlTimestamp } from './timestamps.ts'
import type { Database } from '@adonisjs/lucid/database'
import { countDeletedRowsFromResult } from './consume_rows.ts'
import { packageTables, type PackageTable } from './package_tables.ts'
import type { ResolvedAuthenticationConfig } from './types_authentication.ts'
import type { SessionManagementConfig } from './types_configuration.ts'

export type PruneAuthentication = Pick<
  ResolvedAuthenticationConfig,
  'strategy' | 'tokenTable' | 'tokenType'
>

type ScanState =
  | { status: 'unvisited' }
  | { status: 'partial'; cursor: number }
  | { status: 'complete' }
  | { status: 'missing' }

type ScannedKey = Exclude<keyof PruneCounts, 'socialIdentities'>

const TABLES: Array<[Exclude<ScannedKey, 'accessTokens'>, PackageTable]> = [
  ['recovery', packageTables.passwordResetTokens],
  ['invitations', packageTables.accountInvitations],
  ['emailVerifications', packageTables.emailVerificationTokens],
  ['socialTransactions', packageTables.socialTransactions],
  ['socialSensitiveProofs', packageTables.socialSensitiveProofs],
  ['socialHandoffCodes', packageTables.socialHandoffCodes],
  ['loginLinks', packageTables.loginLinkTokens],
  ['sessions', packageTables.accountSessions],
]

/**
 * Remove expired rows in small batches, rechecking expiry before each deletion.
 *
 * @example
 * ```ts
 * await pruneExpired(db, { dryRun: true }, { idleExpiry: '30d', absoluteExpiry: '90d' })
 * ```
 */
export async function pruneExpired(
  db: Database,
  input: PruneInput = {},
  sessionPolicy?: SessionManagementConfig,
  authentication?: PruneAuthentication
): Promise<PruneCounts> {
  const { counts } = await pruneExpiredWithScanStatus(db, input, sessionPolicy, authentication)
  return counts
}

/**
 * Track whether each table was fully scanned within the shared batch budget. Every table is
 * probed before any deletion; a table that does not exist is reported as `missing` and skipped.
 */
export async function pruneExpiredWithScanStatus(
  db: Database,
  input: PruneInput = {},
  sessionPolicy?: SessionManagementConfig,
  authentication?: PruneAuthentication
): Promise<PruneResult> {
  const batchSize = input.batchSize ?? 100
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 1000)
    throw new InvalidArgumentsException('batchSize must be an integer from 1 to 1000')
  const maxBatches = input.maxBatches ?? 100
  if (!Number.isSafeInteger(maxBatches) || maxBatches < 1 || maxBatches > 1000)
    throw new InvalidArgumentsException('maxBatches must be an integer from 1 to 1000')
  const now = DateTime.utc()
  const cutoff = sqlTimestamp(db, now)
  const tokenCutoff = now.toJSDate()
  const idleCutoff =
    sessionPolicy?.idleExpiry === undefined
      ? undefined
      : sqlTimestamp(db, sessionExpiryCutoff(now, sessionPolicy.idleExpiry))
  const createdCutoff =
    sessionPolicy?.absoluteExpiry === undefined
      ? undefined
      : sqlTimestamp(db, sessionExpiryCutoff(now, sessionPolicy.absoluteExpiry))
  const tokenTarget = authentication?.strategy === 'access_tokens' ? authentication : undefined

  type TableEntry = { key: ScannedKey; table: string; scan: ScanState }

  function selectExpiredRows(entry: Pick<TableEntry, 'key' | 'table'>) {
    const rows = db.from(entry.table)
    if (entry.key === 'accessTokens')
      return rows
        .where('type', tokenTarget!.tokenType)
        .whereNotNull('expires_at')
        .where('expires_at', '<=', tokenCutoff)
    if (
      entry.table !== packageTables.accountSessions ||
      (idleCutoff === undefined && createdCutoff === undefined)
    )
      return rows.where('expires_at', '<=', cutoff)
    return rows.where((query) => {
      query.where('expires_at', '<=', cutoff)
      if (idleCutoff !== undefined) query.orWhere('last_seen_at', '<=', idleCutoff)
      if (createdCutoff !== undefined) query.orWhere('created_at', '<=', createdCutoff)
    })
  }
  const counts: PruneCounts = {
    recovery: 0,
    invitations: 0,
    emailVerifications: 0,
    socialTransactions: 0,
    socialSensitiveProofs: 0,
    socialHandoffCodes: 0,
    loginLinks: 0,
    sessions: 0,
    accessTokens: 0,
    socialIdentities: 0,
  }
  const targets: Array<[ScannedKey, string]> = [...TABLES]
  if (tokenTarget) targets.push(['accessTokens', tokenTarget.tokenTable])
  const tables: TableEntry[] = []
  for (const [key, table] of targets) {
    const scan: ScanState = (await db.connection().schema.hasTable(table))
      ? { status: 'unvisited' }
      : { status: 'missing' }
    tables.push({ key, table, scan })
  }
  const pending = ({ scan }: { scan: ScanState }) =>
    scan.status === 'unvisited' || scan.status === 'partial'
  for (let batch = 0; batch < maxBatches && tables.some(pending);) {
    for (const entry of tables) {
      const { key, scan } = entry
      if (!pending(entry) || batch >= maxBatches) continue
      const cursor = scan.status === 'partial' ? scan.cursor : 0
      // One extra row tells us whether a full batch exhausted the table.
      const selected = await selectExpiredRows(entry)
        .select('id')
        .where('id', '>', cursor)
        .orderBy('id', 'asc')
        .limit(batchSize + 1)
      if (selected.length === 0) {
        entry.scan = { status: 'complete' }
        continue
      }
      batch++
      const ids = selected.slice(0, batchSize).map((row) => row.id as number)
      if (input.dryRun) {
        const [{ total }] = await selectExpiredRows(entry).whereIn('id', ids).count('* as total')
        counts[key] += Number(total)
      } else {
        counts[key] += countDeletedRowsFromResult(
          await selectExpiredRows(entry).whereIn('id', ids).delete()
        )
      }
      entry.scan =
        selected.length <= batchSize
          ? { status: 'complete' }
          : { status: 'partial', cursor: ids[ids.length - 1] }
    }
  }
  const scans: PruneTableScan[] = tables.map(({ key, scan }) => ({ key, status: scan.status }))
  // Keep the command's count row for compatibility. Pending identities survive proof expiry.
  scans.push({ key: 'socialIdentities', status: 'complete' })
  return { counts, scans }
}

export type {
  PruneCounts,
  PruneInput,
  PruneResult,
  PruneScanStatus,
  PruneTableScan,
} from './types_maintenance.ts'
