// Lists and revokes the places a user is signed in, for session and access-token guards.
import { DateTime } from 'luxon'
import { randomUUID } from 'node:crypto'
import { RuntimeException } from '@adonisjs/core/exceptions'
import { requireCurrentAccountInTransaction } from './authentication.ts'
import { invalidateChangedCredentials, writeCredentialRevision } from './credential_revision.ts'
import { requireAuthentication } from './authentication_config.ts'
import { deleteReturning } from './consume_rows.ts'
import { lockUser, transaction } from './db.ts'
import { finishCommitted, createLifecycleEffect, postCommit, settleCommitted } from './effects.ts'
import {
  E_ACCOUNT_KIT_CAPABILITY_DISABLED,
  E_ACCOUNT_KIT_INVALID_SESSION,
  E_ACCOUNT_KIT_SESSION_NOT_FOUND,
  E_ACCOUNT_KIT_USER_NOT_FOUND,
} from './errors.ts'
import { clampSessionExpiry, sessionTable } from './session_tracking.ts'
import { readIsoTimestamp, readTimestamp } from './timestamps.ts'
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
  deps: Pick<ServiceDependencies, 'config' | 'db' | 'revocationOutcomes'>
): ResolvedAuthenticationConfig {
  if (!deps.config.enabled.includes('sessionManagement'))
    throw new E_ACCOUNT_KIT_CAPABILITY_DISABLED('Session management is disabled')
  return requireAuthentication(deps.config)
}

/** Row ids arrive from URLs; anything but a positive integer cannot name a sign-in. */
function requireSignInId(value: unknown): number {
  const id = typeof value === 'string' && /^[1-9]\d*$/.test(value) ? Number(value) : value
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0)
    throw new E_ACCOUNT_KIT_SESSION_NOT_FOUND()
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
      owner: 'tokenable_id',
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
    owner: 'user_id',
    label: 'label',
    lastSeen: 'last_seen_at',
    currentId: row.id as UserId,
  }
}

const isSameId = (left: unknown, right: unknown) => String(left) === String(right)

/**
 * Delete the user's sign-in rows, optionally selecting or excluding one id, and return the ids
 * actually deleted. PostgreSQL and SQLite use `delete ... returning`, so a row another statement
 * removed first is never reported. MySQL has no RETURNING; it locks the rows, then deletes them.
 */
async function deleteSignIns(
  trx: Trx,
  target: { table: string; owner: string },
  userId: UserId,
  filter?: { operator: '=' | '<>'; id: UserId }
): Promise<number[]> {
  if (trx.dialect.name !== 'mysql') {
    const rows = await deleteReturning<{ id: unknown }>(
      trx,
      `delete from ?? where ?? = ?${filter ? ` and id ${filter.operator} ?` : ''} returning id`,
      [target.table, target.owner, userId, ...(filter ? [filter.id] : [])]
    )
    return rows.map((row) => Number(row.id))
  }
  const query = trx.from(target.table).select('id').where(target.owner, userId)
  if (filter) query.where('id', filter.operator, filter.id)
  const rows: Array<{ id: unknown }> = await query.forUpdate()
  const ids = rows.map((row) => Number(row.id))
  if (ids.length > 0) await trx.from(target.table).whereIn('id', ids).delete()
  return ids
}

export function createSignInRegistry(
  deps: Pick<ServiceDependencies, 'config' | 'db' | 'revocationOutcomes'>
) {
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
      return withCurrentSession(input.current, async (trx, target, userId) => {
        const rows = await trx
          .from(target.table)
          .select('id', target.label, 'created_at', target.lastSeen, 'expires_at')
          .where(target.owner, userId)
          .orderBy('id', 'desc')
        const now = DateTime.utc().toMillis()
        const absoluteExpiry =
          deps.config.authentication?.strategy === 'session'
            ? deps.config.sessionManagement.absoluteExpiry
            : undefined
        return rows
          .map((row) => ({
            id: Number(row.id),
            label: (row.label as string | null) ?? null,
            createdAt: readIsoTimestamp(row.created_at),
            lastSeenAt: readIsoTimestamp(row.last_seen_at),
            expiresAt:
              absoluteExpiry === undefined
                ? readIsoTimestamp(row.expires_at)
                : clampSessionExpiry(
                    readTimestamp(row.expires_at)!,
                    readTimestamp(row.created_at)!,
                    absoluteExpiry
                  ).toISO(),
            current: isSameId(row.id, target.currentId),
          }))
          .filter((row) => row.expiresAt === null || Date.parse(row.expiresAt) > now) as SignIn[]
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
          const ids = await deleteSignIns(trx, target, userId, { operator: '=', id })
          if (ids.length !== 1) throw new E_ACCOUNT_KIT_SESSION_NOT_FOUND()
          await notifySessionsRevoked(trx, userId, operationId, ids)
          return { userId, current: isSameId(id, target.currentId) }
        })
      )
      const result = { current: value.current }
      await deps.revocationOutcomes.record(result, () =>
        finishCommitted(fault, 'Sign-in revoked but follow-ups failed', () =>
          announce(value.userId, 1, operationId)
        )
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
          const ids = await deleteSignIns(trx, target, userId, {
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
     * Revoke every sign-in for the target user after the application authorises the operation.
     * Returns the number of deleted rows in the active strategy's sign-in table. With a
     * supplied top-level transaction, the count is provisional and observers wait for commit.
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
      const auth = requireSessionManagement(deps)
      const target =
        auth.strategy === 'access_tokens'
          ? { table: auth.tokenTable, owner: 'tokenable_id' }
          : { table: sessionTable, owner: 'user_id' }
      const operationId = randomUUID()

      async function revoke(trx: Trx) {
        await lockUser(trx, deps.config, input.userId)
        const user = await deps.config.users.findById(input.userId, trx)
        if (!user) throw new E_ACCOUNT_KIT_USER_NOT_FOUND('No account uses that user ID')
        const context = { operation: 'sign_out_everywhere' as const, operationId, userId: user.id }
        await writeCredentialRevision(trx, deps.config, user.id)
        const ids = await deleteSignIns(trx, target, user.id)
        await deps.config.onCredentialsChangedTransaction?.(user, context, trx)
        return { user, context, revokedCount: ids.length }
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
