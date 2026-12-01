// Deletes single-use rows and returns them, on engines with and without DELETE ... RETURNING.
import type { Database } from '@adonisjs/lucid/database'
import { E_ACCOUNT_KIT_CONSUMED_ROWS_CHANGED } from './errors.ts'
import { readTimestamp } from './timestamps.ts'
import type { Trx } from './types.ts'

/**
 * Run a `delete ... returning` statement and return the deleted rows. better-sqlite3 returns the
 * rows directly; pg wraps them in a result object.
 */
export async function deleteReturning<Row>(
  client: Trx | Database,
  sql: string,
  bindings: unknown[]
): Promise<Row[]> {
  const result: unknown = await client.rawQuery(sql, bindings).exec()
  return (Array.isArray(result) ? result : (result as { rows: Row[] }).rows) as Row[]
}

/** The number of rows a delete removed, whatever shape the driver reports it in. */
export function countDeletedRowsFromResult(result: unknown): number {
  return Number(Array.isArray(result) ? result[0] : result)
}

/** MySQL may read an integer column back as a string or bigint, without losing precision. */
function matchesScalar(actual: unknown, expected: string | number): boolean {
  return (
    (typeof actual === 'string' || typeof actual === 'number' || typeof actual === 'bigint') &&
    String(actual) === String(expected)
  )
}

/**
 * Delete the rows of `table` that match `where` and expire after `after`, and return them.
 * PostgreSQL and SQLite use `delete ... returning`. MySQL has no RETURNING, so it locks the rows
 * with `select ... for update` and deletes them by id in the same transaction. Column names are
 * package constants, never input.
 */
export async function consumeRows<Row>(
  trx: Trx,
  table: string,
  where: Record<string, string | number>,
  after: string
): Promise<Row[]> {
  const columns = Object.keys(where)
  if (trx.dialect.name !== 'mysql')
    return deleteReturning<Row>(
      trx,
      `delete from ${table} where ${columns.map((column) => `${column} = ?`).join(' and ')} and expires_at > ? returning *`,
      [...Object.values(where), after]
    )
  // Find the ids without locking, then lock by primary key only. A locking read through the
  // token index would hold that index entry while waiting, and deadlock with a writer that holds
  // the row and is replacing the token.
  const matches: Array<{ id: number }> = await trx
    .from(table)
    .where(where)
    .where('expires_at', '>', after)
    .select('id')
  if (matches.length === 0) return []
  const ids = matches.map((row) => row.id)
  const deadline = readTimestamp(after)!.toMillis()
  const locked: Array<Row & { id: number } & Record<string, unknown>> = await trx
    .from(table)
    .whereIn('id', ids)
    .forUpdate()
  const rows = locked.filter(
    // The locked read is the latest committed row; recheck what the unlocked lookup matched.
    (row) =>
      columns.every((column) => matchesScalar(row[column], where[column])) &&
      readTimestamp(row.expires_at)!.toMillis() > deadline
  )
  if (rows.length === 0) return []
  const deleted = await trx
    .from(table)
    .whereIn(
      'id',
      rows.map((row) => row.id)
    )
    .delete()
  if (countDeletedRowsFromResult(deleted) !== rows.length)
    throw new E_ACCOUNT_KIT_CONSUMED_ROWS_CHANGED(table)
  return rows
}
