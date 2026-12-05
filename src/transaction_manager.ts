import type { Database } from '@adonisjs/lucid/database'
import { transaction } from './transaction.ts'
import { lockRow } from './user_lock.ts'
import type { Trx, UserId } from './types.ts'

/**
 * Runs account-related SQL writes with Account Kit's locking and commit semantics.
 *
 * @example
 * ```ts
 * import { TransactionManager } from '@kevinjohn/adonisjs-account-kit/transaction'
 * import db from '@adonisjs/lucid/services/db'
 *
 * const transactions = new TransactionManager(db)
 * ```
 */
export class TransactionManager {
  readonly #db: Database

  constructor(db: Database) {
    this.#db = db
  }

  /**
   * Run database work in a package transaction. Send notifications after it resolves.
   *
   * Hooks registered with `trx.after('commit', ...)` run after the commit is confirmed, the
   * database connection is released and the nesting scope has cleared, so they may call Account Kit
   * operations. Retry and rolled-back attempts discard their registered commit hooks. A failing
   * commit hook surfaces as `E_ACCOUNT_KIT_POST_COMMIT` instead of being swallowed by Lucid.
   *
   * When the writes commit and a later step fails, `run` throws `E_ACCOUNT_KIT_POST_COMMIT` and does
   * not return the callback's value. This is intended: the error carries no result, so a committed
   * result is never mistaken for a rolled-back one. To keep the value, assign it from inside the
   * callback (each retry overwrites it, so it holds the final attempt's value) and read it only after
   * `error instanceof E_ACCOUNT_KIT_POST_COMMIT`. A rollback can also leave it assigned.
   *
   * @throws {E_ACCOUNT_KIT_POST_COMMIT} When the writes committed and a step after the commit failed.
   * @throws {AggregateError} When transaction work and cleanup both fail, or multiple cleanup steps fail.
   * @throws {RuntimeException} When the callback throws `E_ACCOUNT_KIT_POST_COMMIT` or
   *   `E_ACCOUNT_KIT_DELIVERY`. Nothing has committed, so the work rolls back; the original error is the `cause`.
   *
   * @example
   * ```ts
   * await transactions.run(async (trx) => {
   *   await trx.from('users').where('id', userId).update({ display_name: 'Sam Example' })
   * })
   * ```
   *
   * @example
   * ```ts
   * import { randomUUID } from 'node:crypto'
   * import { E_ACCOUNT_KIT_POST_COMMIT } from '@kevinjohn/adonisjs-account-kit/errors'
   *
   * let membershipId: string | undefined
   * try {
   *   membershipId = await transactions.run(async (trx) => {
   *     const id = randomUUID()
   *     await trx.table('memberships').insert({ id, user_id: userId })
   *     membershipId = id
   *     return id
   *   })
   * } catch (error) {
   *   if (!(error instanceof E_ACCOUNT_KIT_POST_COMMIT)) throw error
   *   // The insert committed; membershipId holds the final attempt's value.
   * }
   * ```
   */
  run<T>(callback: (trx: Trx) => Promise<T>): Promise<T> {
    return transaction(this.#db, callback)
  }

  /**
   * Lock a physical row on PostgreSQL or MySQL. On SQLite, pass the transaction from
   * `TransactionManager.run` or an Account Kit hook so the writer lock is already held.
   *
   * @example
   * ```ts
   * await transactions.run(async (trx) => {
   *   await transactions.lockRow(trx, 'users', userId)
   * })
   * ```
   */
  async lockRow(trx: Trx, table: string, id: UserId): Promise<void> {
    await lockRow(trx, table, id)
  }
}
