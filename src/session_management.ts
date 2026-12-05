// Lists and revokes the places a user is signed in, for session and access-token guards.
import { accessTokenOwner } from './access_token_owner.ts'
import { DateTime } from 'luxon'
import { randomUUID } from 'node:crypto'
import { RuntimeException } from '@adonisjs/core/exceptions'
import { requireCurrentAccountInTransaction } from './authentication.ts'
import { invalidateChangedCredentials } from './credential_revision.ts'
import { requireAuthentication } from './authentication_config.ts'
import { deleteReturning } from './consume_rows.ts'
import { lockUser, transaction } from './db.ts'
import { finishCommitted, createLifecycleEffect, postCommit, settleCommitted } from './effects.ts'
import {
  E_ACCOUNT_KIT_CAPABILITY_DISABLED,
  E_ACCOUNT_KIT_INVALID_CONFIGURATION,
  E_ACCOUNT_KIT_INVALID_SESSION,
  E_ACCOUNT_KIT_SESSION_NOT_FOUND,
  E_ACCOUNT_KIT_USER_NOT_FOUND,
} from './errors.ts'
import { readSessionExpiry, sessionExpiryCutoff } from './session_expiry.ts'
import { sessionTable } from './session_tracking.ts'
import { readIsoTimestamp, sqlTimestamp } from './timestamps.ts'
import { hashToken } from './tokens.ts'
import { afterTransactionCommit, assertSQLiteWriterLock } from './transaction.ts'
import type {
  AccountUser,
  CredentialChangeContext,
  CurrentAccountInput,
  ResolvedAuthenticationConfig,
  SignIn,
  Trx,
  UserId,
} from './types.ts'
import type { ServiceDependencies } from './service_dependencies.ts'

function requireSessionManagement(
  deps: Pick<ServiceDependencies, 'config' | 'db'>
): ResolvedAuthenticationConfig {
  if (!deps.config.enabled.includes('sessionManagement'))
    throw new E_ACCOUNT_KIT_CAPABILITY_DISABLED('Session management is disabled')
  return requireAuthentication(deps.config)
}

/** A positive safe integer, or its decimal string, as a number; anything else is `undefined`. */
function parseSignInId(value: unknown): number | undefined {
  const id = typeof value === 'string' && /^[1-9]\d*$/.test(value) ? Number(value) : value
  return typeof id === 'number' && Number.isSafeInteger(id) && id > 0 ? id : undefined
}

/** Row ids arrive from URLs; anything but a positive integer cannot name a sign-in. */
function requireSignInId(value: unknown): number {
  const id = parseSignInId(value)
  if (id === undefined) throw new E_ACCOUNT_KIT_SESSION_NOT_FOUND()
  return id
}

/**
 * The table, owner column, label and last-seen column expressions, and id of the caller's own
 * sign-in.
 */
async function requireSignInStorage(
  trx: Trx,
  auth: ResolvedAuthenticationConfig,
  current: CurrentAccountInput
) {
  if (auth.strategy === 'access_tokens')
    return {
      table: auth.tokenTable,
      owner: accessTokenOwner(auth, current.userId),
      label: 'name as label',
      lastSeen: 'last_used_at as last_seen_at',
      currentId: current.tokenId!,
    }
  const row = await trx
    .from(sessionTable)
    .select('id')
    .where('handle_hash', hashToken(current.sessionHandle!))
    .first()
  // A concurrent sign-out can delete the row after the caller was authenticated.
  if (!row) throw new E_ACCOUNT_KIT_INVALID_SESSION()
  return {
    table: sessionTable,
    owner: { user_id: current.userId },
    label: 'label',
    lastSeen: 'last_seen_at',
    currentId: row.id as UserId,
  }
}

const isSameId = (left: unknown, right: unknown) => String(left) === String(right)

/**
 * Sign-in ids are published as numbers, so a stored id must be a positive safe integer. A UUID or
 * larger key in the access-token table would otherwise become `NaN` or a rounded, wrong id.
 */
function readStoredSignInId(value: unknown): number {
  const id = parseSignInId(value)
  if (id === undefined)
    throw new E_ACCOUNT_KIT_INVALID_CONFIGURATION(
      'authentication.tokenTable',
      'account_kit: authentication.tokenTable ids must be positive safe integers'
    )
  return id
}

/**
 * Delete the user's sign-in rows, optionally selecting or excluding one id, and return the ids
 * actually deleted. PostgreSQL and SQLite use `delete ... returning`, so a row another statement
 * removed first is never reported. MySQL has no RETURNING; it locks the rows, then deletes them.
 */
async function deleteSignIns(
  trx: Trx,
  target: Awaited<ReturnType<typeof requireSignInStorage>>,
  filter?: { operator: '=' | '<>'; id: UserId }
): Promise<number[]> {
  if (trx.dialect.name !== 'mysql') {
    const ownerColumns = Object.entries(target.owner)
    const ownerCondition = ownerColumns.map(() => '?? = ?').join(' and ')
    const rows = await deleteReturning<{ id: unknown }>(
      trx,
      `delete from ?? where ${ownerCondition}${filter ? ` and id ${filter.operator} ?` : ''} returning id`,
      [target.table, ...ownerColumns.flat(), ...(filter ? [filter.id] : [])]
    )
    return rows.map((row) => readStoredSignInId(row.id))
  }
  const query = trx.from(target.table).select('id').where(target.owner)
  if (filter) query.where('id', filter.operator, filter.id)
  const rows: Array<{ id: unknown }> = await query.forUpdate()
  const ids = rows.map((row) => readStoredSignInId(row.id))
  // Delete by the driver's own values, not the published numbers.
  const stored = rows.map((row) => row.id as UserId)
  if (stored.length > 0)
    await trx.from(target.table).where(target.owner).whereIn('id', stored).delete()
  return ids
}

export function createSignInManagement(deps: Pick<ServiceDependencies, 'config' | 'db'>) {
  /**
   * Authenticate the caller and run `mutate` in one transaction under the account lock.
   *
   * @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed.
   */
  async function withCurrentSession<T>(
    current: CurrentAccountInput,
    mutate: (
      trx: Trx,
      target: Awaited<ReturnType<typeof requireSignInStorage>>,
      userId: UserId
    ) => Promise<T>
  ): Promise<T> {
    const auth = requireSessionManagement(deps)
    return transaction(deps.db, async (trx) => {
      const account = await requireCurrentAccountInTransaction(deps, current, trx)
      return mutate(trx, await requireSignInStorage(trx, auth, current), account.id)
    })
  }

  async function announce(userId: UserId, count: number, operationId: string): Promise<void> {
    await postCommit('Sign-ins revoked but a follow-up failed', [
      createLifecycleEffect(deps.config, { type: 'sessions.revoked', userId, operationId, count }),
    ])
  }

  /** Run `onSessionsRevokedTransaction` for rows this call deleted. */
  async function notifySessionsRevoked(
    trx: Trx,
    userId: UserId,
    operationId: string,
    signInIds: number[]
  ) {
    if (!deps.config.onSessionsRevokedTransaction) return
    const user = (await deps.config.users.findById(userId, trx))!
    await deps.config.onSessionsRevokedTransaction(
      user,
      { userId, operationId, signInIds: Object.freeze(signInIds) },
      trx
    )
  }

  function announceSignOut(user: AccountUser, context: CredentialChangeContext): Promise<void> {
    return postCommit('Signed out everywhere but a follow-up failed', [
      { kind: 'observer', run: () => deps.config.onCredentialsChanged?.(user, context) },
      createLifecycleEffect(deps.config, {
        type: 'sessions.revoked_all',
        userId: user.id,
        operationId: context.operationId,
      }),
    ])
  }

  return {
    /**
     * Every live sign-in of the caller, newest first, with the caller's own marked `current`.
     *
     * @example
     * ```ts
     * await kit.authentication.sessions.list({ current })
     * ```
     *
     * @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed.
     */
    list(input: { current: CurrentAccountInput }): Promise<SignIn[]> {
      return withCurrentSession(input.current, async (trx, target) => {
        const now = DateTime.utc()
        const nowMillis = now.toMillis()
        const sessionStrategy = deps.config.authentication?.strategy === 'session'
        const cutoff = sessionStrategy ? sqlTimestamp(trx, now) : now.toJSDate()
        const query = trx
          .from(target.table)
          .select('id', target.label, 'created_at', target.lastSeen, 'expires_at')
          .where(target.owner)
          .where((expires) => expires.whereNull('expires_at').orWhere('expires_at', '>', cutoff))
        if (sessionStrategy) {
          query.where(
            'last_seen_at',
            '>',
            sqlTimestamp(trx, sessionExpiryCutoff(now, deps.config.sessionManagement.idleExpiry))
          )
          if (deps.config.sessionManagement.absoluteExpiry !== undefined) {
            query.where(
              'created_at',
              '>',
              sqlTimestamp(
                trx,
                sessionExpiryCutoff(now, deps.config.sessionManagement.absoluteExpiry)
              )
            )
          }
        }
        const rows = await query.orderBy('id', 'desc')
        return rows
          .map((row) => ({
            id: readStoredSignInId(row.id),
            label: (row.label as string | null) ?? null,
            createdAt: readIsoTimestamp(row.created_at),
            lastSeenAt: readIsoTimestamp(row.last_seen_at),
            expiresAt: sessionStrategy
              ? readSessionExpiry(row, deps.config.sessionManagement)
              : readIsoTimestamp(row.expires_at),
            current: isSameId(row.id, target.currentId),
          }))
          .filter(
            (row) => row.expiresAt === null || Date.parse(row.expiresAt) > nowMillis
          ) as SignIn[]
      })
    },

    /**
     * Sign out one sign-in. Unknown ids and other users' ids are indistinguishable.
     *
     * @example
     * ```ts
     * await kit.authentication.sessions.revoke({ current, id: signInId })
     * ```
     *
     * @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed.
     */
    async revoke(input: {
      current: CurrentAccountInput
      id: unknown
    }): Promise<{ current: boolean }> {
      const id = requireSignInId(input.id)
      const operationId = randomUUID()
      const { value, fault } = await settleCommitted(
        withCurrentSession(input.current, async (trx, target, userId) => {
          const ids = await deleteSignIns(trx, target, { operator: '=', id })
          if (ids.length !== 1) throw new E_ACCOUNT_KIT_SESSION_NOT_FOUND()
          await notifySessionsRevoked(trx, userId, operationId, ids)
          return { userId, current: isSameId(id, target.currentId) }
        })
      )
      const result = { current: value.current }
      await finishCommitted(
        fault,
        'Sign-in revoked but follow-ups failed',
        () => announce(value.userId, 1, operationId),
        { kind: 'session_revocation', current: value.current }
      )
      return result
    },

    /**
     * Sign out every other sign-in; the caller's own stays valid.
     *
     * @example
     * ```ts
     * await kit.authentication.sessions.revokeOthers({ current })
     * ```
     *
     * @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed.
     */
    async revokeOthers(input: { current: CurrentAccountInput }): Promise<{ count: number }> {
      const operationId = randomUUID()
      const { value, fault } = await settleCommitted(
        withCurrentSession(input.current, async (trx, target, userId) => {
          const ids = await deleteSignIns(trx, target, {
            operator: '<>',
            id: target.currentId,
          })
          if (ids.length > 0) await notifySessionsRevoked(trx, userId, operationId, ids)
          return { userId, count: ids.length }
        })
      )
      await finishCommitted(fault, 'Sign-ins revoked but follow-ups failed', () =>
        announce(value.userId, value.count, operationId)
      )
      return { count: value.count }
    },

    /**
     * Sign out everywhere, including here: a credential change with its usual hooks.
     *
     * @example
     * ```ts
     * await kit.authentication.sessions.revokeAll({ current })
     * ```
     *
     * @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed.
     */
    async revokeAll(input: { current: CurrentAccountInput }): Promise<void> {
      const operationId = randomUUID()
      const { value, fault } = await settleCommitted(
        withCurrentSession(input.current, async (trx, _target, userId) => {
          const user = (await deps.config.users.findById(userId, trx))!
          const context = { operation: 'sign_out_everywhere' as const, operationId, userId }
          await invalidateChangedCredentials(trx, deps.config, user, context)
          return { user, context }
        })
      )
      await finishCommitted(fault, 'Signed out everywhere but follow-ups failed', () =>
        announceSignOut(value.user, value.context)
      )
    },

    /**
     * Revoke the target user’s sign-ins, outstanding sign-in links and pending social proofs and
     * callbacks after the application authorises the operation.
     * Returns the number of deleted rows in the active strategy's sign-in table. With a
     * supplied top-level transaction, the count is provisional and observers wait for commit.
     * With a caller-owned Lucid transaction, Account Kit logs observer failures through
     * `NODE_DEBUG=account-kit:transaction` so Lucid can run the remaining after-commit hooks.
     * When Account Kit owns the transaction, observer failures surface as `E_ACCOUNT_KIT_POST_COMMIT`.
     *
     * @example
     * ```ts
     * const { revokedCount } = await kit.authentication.sessions.revokeAllForUser({ userId })
     * ```
     *
     * @throws {E_ACCOUNT_KIT_USER_NOT_FOUND} If the target account does not exist.
     * @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed.
     */
    async revokeAllForUser(input: {
      userId: UserId
      trx?: Trx
    }): Promise<{ revokedCount: number }> {
      requireSessionManagement(deps)
      const operationId = randomUUID()

      async function revoke(trx: Trx) {
        await lockUser(trx, deps.config, input.userId)
        const user = await deps.config.users.findById(input.userId, trx)
        if (!user) throw new E_ACCOUNT_KIT_USER_NOT_FOUND('No account uses that user ID')
        const context = { operation: 'sign_out_everywhere' as const, operationId, userId: user.id }
        const revokedCount = await invalidateChangedCredentials(trx, deps.config, user, context)
        return { user, context, revokedCount }
      }

      if (input.trx) {
        const trx = input.trx
        assertSQLiteWriterLock(trx)
        if (trx.getWriteClient().parentTransaction)
          throw new RuntimeException(
            'Account Kit session revocation requires a top-level transaction'
          )
        const { user, context, revokedCount } = await revoke(trx)
        afterTransactionCommit(trx, () => announceSignOut(user, context))
        return { revokedCount }
      }

      const { value, fault } = await settleCommitted(transaction(deps.db, revoke))
      await finishCommitted(fault, 'Signed out everywhere but follow-ups failed', () =>
        announceSignOut(value.user, value.context)
      )
      return { revokedCount: value.revokedCount }
    },
  }
}
