import { RuntimeException } from '@adonisjs/core/exceptions'
// Transaction engine: SQLite busy-retry, and PostgreSQL and MySQL commit wrapping with committed-fault reporting.
import { AsyncLocalStorage } from 'node:async_hooks'
import { performance } from 'node:perf_hooks'
import type { Database } from '@adonisjs/lucid/database'
import { debugTransaction } from './debug.ts'
import { E_ACCOUNT_KIT_POST_COMMIT, isCommittedFailure } from './errors.ts'
import type { Trx } from './types.ts'

const SQLITE_RETRY_MS = 10
const SQLITE_DEADLINE_MS = 5000

export function isSQLiteDialect(name: string): boolean {
  return name === 'better-sqlite3' || name === 'sqlite3'
}

interface BetterSQLiteConnection {
  inTransaction: boolean
  exec(sql: string): void
  pragma(sql: string, options?: { simple: boolean }): unknown
}

interface AsyncSQLiteConnection {
  exec(sql: string, callback: (error: Error | null) => void): void
  get(sql: string, callback: (error: Error | null, row: { timeout: number }) => void): void
}

type SQLiteConnection = (BetterSQLiteConnection | AsyncSQLiteConnection) & {
  __knex__disposed?: Error
}

async function readBusyTimeout(sqlite: SQLiteConnection): Promise<number> {
  if ('pragma' in sqlite) return Number(sqlite.pragma('busy_timeout', { simple: true }))
  return new Promise((resolve, reject) => {
    sqlite.get('PRAGMA busy_timeout', (error, row) => {
      if (error) reject(error)
      else resolve(row.timeout)
    })
  })
}

async function writeBusyTimeout(sqlite: SQLiteConnection, timeout: number): Promise<void> {
  if ('pragma' in sqlite) {
    sqlite.pragma(`busy_timeout = ${timeout}`)
    return
  }
  await execSQLite(sqlite, `PRAGMA busy_timeout = ${timeout}`)
}

function execSQLite(sqlite: AsyncSQLiteConnection, statement: string): Promise<void> {
  return new Promise((resolve, reject) => {
    sqlite.exec(statement, (error) => {
      if (error) reject(error)
      else resolve()
    })
  })
}

async function rollbackSQLite(sqlite: SQLiteConnection): Promise<void> {
  if ('inTransaction' in sqlite) {
    if (sqlite.inTransaction) sqlite.exec('ROLLBACK')
    return
  }
  try {
    await execSQLite(sqlite, 'ROLLBACK')
  } catch (error) {
    // node-sqlite3 has no transaction-state accessor. A failed BEGIN may leave nothing to undo.
    if (
      !(error instanceof Error) ||
      !('code' in error) ||
      error.code !== 'SQLITE_ERROR' ||
      !error.message.includes('cannot rollback - no transaction is active')
    )
      throw error
  }
}

type AttemptPhase<T> =
  | { status: 'open' | 'rolled_back' }
  | { status: 'committing' | 'committed'; result: T }
  | { status: 'dirty_cleanup'; failures: unknown[] }

interface TransactionAttempt<T> {
  phase: AttemptPhase<T>
}

function isBusy(error: unknown): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    (error.code === 'SQLITE_BUSY' || error.code === 'SQLITE_BUSY_SNAPSHOT')
  )
}

async function lockSQLiteTransaction(trx: Trx): Promise<void> {
  let rows: Array<{ id: number }>
  try {
    rows = await trx
      .rawQuery('update account_transaction_lock set version = version where id = 1 returning id')
      .exec()
  } catch (error) {
    if (
      (error as { code?: string; message?: string }).code === 'SQLITE_ERROR' &&
      (error as Error).message.includes('no such table: account_transaction_lock')
    ) {
      throw new RuntimeException(
        'Account kit SQLite transaction lock is missing; run the account_transaction_lock migration',
        { cause: error }
      )
    }
    throw error
  }
  if (rows.length !== 1) {
    throw new RuntimeException(
      'Account kit SQLite transaction lock row is missing; restore singleton id=1'
    )
  }
}

/** @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed. */
async function commitTransaction<T>(
  trx: Trx,
  attempt: TransactionAttempt<T>,
  result: T,
  sqlite?: SQLiteConnection
): Promise<void> {
  attempt.phase = { status: 'committing', result }
  const knexTrx = trx.getWriteClient()
  const completion = knexTrx.executionPromise
  void completion.catch(() => {})
  const originalCommit = knexTrx.commit

  // Knex can resolve its COMMIT query even when the database rejects it. Lucid must not
  // emit commit or run after-commit hooks until Knex's completion promise settles.
  /** @throws {AggregateError} If commit and rollback cleanup both fail. */
  knexTrx.commit = (async () => {
    try {
      await originalCommit.call(knexTrx)
      await completion
      attempt.phase = { status: 'committed', result }
    } catch (error) {
      const cleanup: unknown[] = []
      try {
        if (sqlite) await rollbackSQLite(sqlite)
      } catch (failure) {
        cleanup.push(failure)
      }
      // Knex has completed and released the failed transaction. PostgreSQL has
      // rolled it back; SQLite may need the native cleanup above. Emit Lucid's
      // rollback lifecycle without sending another query through a closed client.
      const originalRollback = knexTrx.rollback
      knexTrx.rollback = (() => Promise.resolve()) as typeof originalRollback
      try {
        await trx.rollback()
      } catch (failure) {
        cleanup.push(failure)
      } finally {
        knexTrx.rollback = originalRollback
      }
      attempt.phase = cleanup.length
        ? { status: 'dirty_cleanup', failures: cleanup }
        : { status: 'rolled_back' }
      throw sqlite ? error : combineFailures(error, cleanup)
    }
  }) as typeof originalCommit

  try {
    await trx.commit()
  } finally {
    knexTrx.commit = originalCommit
  }
}

/** Wait for the database rollback before Lucid emits the corresponding lifecycle event. */
async function rollbackTransaction(trx: Trx): Promise<void> {
  const knexTrx = trx.getWriteClient()
  const completion = knexTrx.executionPromise
  void completion.catch(() => {})
  const originalRollback = knexTrx.rollback
  knexTrx.rollback = (async () => {
    await originalRollback.call(knexTrx)
    await completion
  }) as typeof originalRollback
  try {
    await trx.rollback()
  } finally {
    knexTrx.rollback = originalRollback
  }
}

/** @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed. */
async function runAndCommit<T>(
  trx: Trx,
  callback: (trx: Trx) => Promise<T>,
  attempt: TransactionAttempt<T>,
  sqlite?: SQLiteConnection
): Promise<T> {
  try {
    const result = await callback(trx)
    await commitTransaction(trx, attempt, result, sqlite)
    return result
  } catch (error) {
    if (!trx.isCompleted) {
      try {
        await rollbackTransaction(trx)
        attempt.phase = { status: 'rolled_back' }
      } catch (failure) {
        attempt.phase = { status: 'dirty_cleanup', failures: [failure] }
        throw sqlite ? error : combineFailures(error, [failure])
      }
    }
    throw error
  }
}

function combineFailures(primary: unknown, cleanup: unknown[], failed = true): unknown {
  if (cleanup.length === 0) return primary
  return !failed && cleanup.length === 1
    ? cleanup[0]
    : new AggregateError(failed ? [primary, ...cleanup] : cleanup)
}

/**
 * Timestamps are written as UTC wall time; mysql2's default `timezone: 'local'` would read them
 * back shifted by the host's offset and push credential revisions forward on every change.
 *
 * This checks only mysql2's client `timezone` option, not the MySQL server session `time_zone`;
 * `account-kit:doctor` verifies that `@@session.time_zone` resolves to UTC (`+00:00`).
 */
function requireUtcMysqlClient(db: Database, connectionName: string): void {
  const config = db.manager.get(connectionName)?.config
  const timezone = (config?.connection as { timezone?: string } | undefined)?.timezone
  if (timezone === 'Z' || timezone === '+00:00') return
  throw new RuntimeException(
    `Account kit requires timezone: 'Z' on the MySQL connection "${connectionName}" (found ${JSON.stringify(timezone ?? 'local')})`
  )
}

/**
 * MySQL runs at READ COMMITTED so reads after a row lock see the latest committed rows; InnoDB's
 * default REPEATABLE READ would keep serving the snapshot taken before the lock was granted.
 */
function beginTransaction(
  db: Database,
  connection: ReturnType<Database['connection']>
): Promise<Trx> {
  if (connection.dialect.name !== 'mysql') return connection.transaction()
  requireUtcMysqlClient(db, connection.connectionName)
  // Lucid forwards options only from the second argument; the options-only overload drops them.
  const begin = connection.transaction.bind(connection) as unknown as (
    callback: undefined,
    options: { isolationLevel: 'read committed' }
  ) => Promise<Trx>
  return begin(undefined, { isolationLevel: 'read committed' })
}

type Connection = ReturnType<Database['connection']>

async function beginSQLiteTransaction(
  connection: Connection,
  sqlite: SQLiteConnection
): Promise<Trx> {
  if (!('pinnedConnection' in connection)) {
    return connection.transaction(undefined as never, { connection: sqlite } as never)
  }

  // Lucid 22.5 takes the checkout from the query client instead of the transaction options.
  // Database.connection() gives each Account Kit transaction operation its own query client.
  const queryClient = connection as { pinnedConnection: unknown }
  const previous = queryClient.pinnedConnection
  queryClient.pinnedConnection = sqlite
  try {
    return await connection.transaction()
  } finally {
    queryClient.pinnedConnection = previous
  }
}

/** Name a failure by its `code` or class name for diagnostics. */
function failureName(error: unknown): string {
  if (typeof error !== 'object' || error === null) return typeof error
  const code = (error as { code?: unknown }).code
  if (typeof code === 'string' && /^[\w.-]{1,64}$/.test(code)) return code
  return error.constructor?.name || 'Object'
}

type CommitFollowUp = () => void | Promise<void>
interface TransactionScope {
  trx?: Trx
  followUps: CommitFollowUp[]
}

/**
 * Holds the transaction state every TransactionManager shares: the SQLite writer locks, the
 * private results of committed failures and the open package transaction scope.
 */
class TransactionEngine {
  readonly #sqliteWriterTransactions = new WeakSet<Trx>()
  /** Internal operation data retained privately for a committed failure, never placed on the public error. */
  readonly #committedResults = new WeakMap<object, { value: unknown }>()
  /** Set while a package transaction runs, so a nested call fails instead of hanging. */
  readonly #insideTransaction = new AsyncLocalStorage<TransactionScope>()

  assertSQLiteWriterLock(trx: Trx): void {
    if (isSQLiteDialect(trx.dialect.name) && !this.#sqliteWriterTransactions.has(trx))
      throw new RuntimeException(
        'Account Kit locking on SQLite requires a transaction from TransactionManager.run or an Account Kit hook'
      )
  }

  async ensureSQLiteWriterLock(trx: Trx): Promise<void> {
    if (!isSQLiteDialect(trx.dialect.name) || this.#sqliteWriterTransactions.has(trx)) return
    await lockSQLiteTransaction(trx)
    this.#sqliteWriterTransactions.add(trx)
    const forgetLock = () => {
      this.#sqliteWriterTransactions.delete(trx)
    }
    void trx.getWriteClient().executionPromise.then(forgetLock, forgetLock)
  }

  #createPostCommitError<T>(
    cause: unknown,
    result: T
  ): InstanceType<typeof E_ACCOUNT_KIT_POST_COMMIT> {
    const error = new E_ACCOUNT_KIT_POST_COMMIT('Account change committed but a follow-up failed', {
      cause,
    })
    this.#committedResults.set(error, { value: result })
    return error
  }

  getCommittedResult<T>(error: unknown): { value: T } | null {
    if (typeof error !== 'object' || error === null) return null
    return (this.#committedResults.get(error) as { value: T } | undefined) ?? null
  }

  /**
   * One SQLite attempt on a dedicated connection, with busy_timeout off and cleanup afterwards.
   *
   * @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed.
   */
  async #runSqliteTransactionAttempt<T>(
    connection: Connection,
    callback: (trx: Trx) => Promise<T>,
    attempt: TransactionAttempt<T>
  ): Promise<T> {
    const client = connection.getWriteClient().client
    const sqlite = (await client.acquireConnection()) as SQLiteConnection
    let timeout: number | undefined
    let result: T | undefined
    let failure: unknown
    let failed = false
    const cleanup: unknown[] = []
    try {
      timeout = await readBusyTimeout(sqlite)
      await writeBusyTimeout(sqlite, 0)
      const trx = await beginSQLiteTransaction(connection, sqlite)
      result = await runAndCommit(
        trx,
        async (sqliteTrx) => {
          await lockSQLiteTransaction(sqliteTrx)
          this.#sqliteWriterTransactions.add(sqliteTrx)
          try {
            return await callback(sqliteTrx)
          } finally {
            this.#sqliteWriterTransactions.delete(sqliteTrx)
          }
        },
        attempt,
        sqlite
      )
    } catch (error) {
      failure = error
      failed = true
    } finally {
      try {
        const needsRollback =
          'inTransaction' in sqlite
            ? sqlite.inTransaction
            : attempt.phase.status !== 'committed' && attempt.phase.status !== 'rolled_back'
        if (needsRollback) await rollbackSQLite(sqlite)
      } catch (error) {
        cleanup.push(error)
      }
      try {
        if (timeout !== undefined) await writeBusyTimeout(sqlite, timeout)
      } catch (error) {
        cleanup.push(error)
      }
      if (cleanup.length > 0 || ('inTransaction' in sqlite && sqlite.inTransaction))
        sqlite.__knex__disposed = new Error('Account kit discarded a dirty SQLite connection')
      try {
        await client.releaseConnection(sqlite)
      } catch (error) {
        cleanup.push(error)
      }
    }
    if (attempt.phase.status === 'dirty_cleanup') cleanup.unshift(...attempt.phase.failures)
    if (cleanup.length > 0 && attempt.phase.status !== 'committed')
      attempt.phase = { status: 'dirty_cleanup', failures: cleanup }
    if (failed || cleanup.length > 0) throw combineFailures(failure, cleanup, failed)
    return result as T
  }

  /**
   * Retry SQLite attempts on SQLITE_BUSY until the deadline; never retry after a commit.
   *
   * @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed.
   */
  async #runSqliteTransaction<T>(
    connection: Connection,
    callback: (trx: Trx) => Promise<T>
  ): Promise<T> {
    const deadline = performance.now() + SQLITE_DEADLINE_MS
    for (;;) {
      const attempt: TransactionAttempt<T> = { phase: { status: 'open' } }
      try {
        return await this.#runSqliteTransactionAttempt(connection, callback, attempt)
      } catch (error) {
        if (attempt.phase.status === 'committed')
          throw this.#createPostCommitError(error, attempt.phase.result)
        if (
          attempt.phase.status === 'dirty_cleanup' ||
          !isBusy(error) ||
          performance.now() >= deadline
        )
          throw error
        await new Promise((resolve) =>
          setTimeout(resolve, Math.min(SQLITE_RETRY_MS, Math.max(0, deadline - performance.now())))
        )
      }
    }
  }

  afterTransactionCommit(trx: Trx, followUp: CommitFollowUp): void {
    const scope = this.#insideTransaction.getStore()
    if (scope?.trx === trx) {
      scope.followUps.push(followUp)
      return
    }

    trx.after('commit', async () => {
      // Lucid's commit query can resolve before Knex reports a deferred constraint failure.
      const committed = await trx.getWriteClient().executionPromise.then(
        () => true,
        () => false
      )
      if (!committed) return

      try {
        await followUp()
      } catch (error) {
        // The code or class name only: a message or stack can carry account data.
        debugTransaction(
          'Account change committed but an application transaction hook failed: %s',
          failureName(error)
        )
      }
    })
  }

  assertOutsideAccountKitTransaction(): void {
    if (this.#insideTransaction.getStore())
      throw new RuntimeException(
        'Account kit transactions cannot be nested; use the trx you were given'
      )
  }

  /** @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed. */
  async transaction<T>(db: Database, callback: (trx: Trx) => Promise<T>): Promise<T> {
    const connection = db.connection()
    if (connection.isTransaction)
      throw new RuntimeException('Account kit requires its own transaction')
    this.assertOutsideAccountKitTransaction()
    const scope: TransactionScope = { followUps: [] }
    let value: T
    const failures: unknown[] = []
    try {
      value = await this.#insideTransaction.run(scope, () =>
        this.#openTransaction(db, connection, async (trx) => {
          // Every SQLite retry gets a fresh queue. Only the committed attempt publishes its effects.
          scope.followUps = []
          scope.trx = trx
          const originalAfter = trx.after
          // Route commit hooks into the post-commit queue so they run outside the nesting scope
          // after the connection is released, and their failures surface as E_ACCOUNT_KIT_POST_COMMIT.
          trx.after = ((event, handler) => {
            if (event === 'commit') {
              scope.followUps.push(handler)
              return trx
            }
            return originalAfter.call(trx, event, handler)
          }) as typeof originalAfter
          try {
            return await callback(trx)
          } catch (error) {
            // Nothing has committed yet, so a committed-class error here would report rolled-back
            // work as committed.
            if (isCommittedFailure(error))
              throw new RuntimeException(
                'An Account Kit transaction callback threw a committed-failure error before commit',
                { cause: error }
              )
            throw error
          } finally {
            trx.after = originalAfter
            scope.trx = undefined
          }
        })
      )
    } catch (error) {
      const committed = this.getCommittedResult<T>(error)
      if (!committed || scope.followUps.length === 0) throw error
      value = committed.value
      failures.push((error as Error).cause)
    }

    for (const followUp of scope.followUps) {
      try {
        await followUp()
      } catch (error) {
        failures.push(error instanceof E_ACCOUNT_KIT_POST_COMMIT ? error.cause : error)
      }
    }
    if (failures.length > 0) {
      throw this.#createPostCommitError(failures.length === 1 ? failures[0] : failures, value)
    }
    return value
  }

  /** @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed. */
  async #openTransaction<T>(
    db: Database,
    connection: Connection,
    callback: (trx: Trx) => Promise<T>
  ): Promise<T> {
    if (isSQLiteDialect(connection.dialect.name))
      return this.#runSqliteTransaction(connection, callback)

    const attempt: TransactionAttempt<T> = { phase: { status: 'open' } }
    try {
      return await runAndCommit(await beginTransaction(db, connection), callback, attempt)
    } catch (error) {
      if (attempt.phase.status === 'committed')
        throw this.#createPostCommitError(error, attempt.phase.result)
      throw error
    }
  }
}

const engine = new TransactionEngine()

/** SQLite row locks are only valid while the package transaction holds the writer lock. */
export function assertSQLiteWriterLock(trx: Trx): void {
  engine.assertSQLiteWriterLock(trx)
}

/**
 * Acquire the Kit's SQLite writer lock through an existing caller transaction. Reuse a lock
 * the transaction already holds, including one acquired by TransactionManager.run.
 */
export function ensureSQLiteWriterLock(trx: Trx): Promise<void> {
  return engine.ensureSQLiteWriterLock(trx)
}

export function getCommittedResult<T>(error: unknown): { value: T } | null {
  return engine.getCommittedResult<T>(error)
}

/**
 * Defer an effect until the database confirms a top-level commit. Account Kit reports its queued
 * failures to the caller. An application-owned Lucid transaction logs hook failures and continues
 * because Lucid suppresses hook rejections and stops running the remaining hooks.
 */
export function afterTransactionCommit(trx: Trx, followUp: CommitFollowUp): void {
  engine.afterTransactionCommit(trx, followUp)
}

/** Refuse work that would open a nested package transaction or wait for its writer lock. */
export function assertOutsideAccountKitTransaction(): void {
  engine.assertOutsideAccountKitTransaction()
}

/**
 * Run a database-only callback; callers perform notifications after this resolves.
 *
 * @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed.
 * @throws {RuntimeException} If the callback throws a committed-class error; the work rolls back.
 */
export function transaction<T>(db: Database, callback: (trx: Trx) => Promise<T>): Promise<T> {
  return engine.transaction(db, callback)
}
