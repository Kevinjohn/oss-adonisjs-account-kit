import { DateTime } from 'luxon'
import { readIsoTimestamp, sqlTimestamp } from './timestamps.ts'
import { randomUUID } from 'node:crypto'
import { countDeletedRowsFromResult } from './consume_rows.ts'
import { lockUser, transaction } from './db.ts'
import { finishCommitted, createLifecycleEffect, postCommit, settleCommitted } from './effects.ts'
import {
  E_ACCOUNT_KIT_EMAIL_ALREADY_REGISTERED,
  E_ACCOUNT_KIT_AUTHORIZATION,
  E_ACCOUNT_KIT_INVALID_INPUT,
  E_ACCOUNT_KIT_INVITATION_NOT_FOUND,
  E_ACCOUNT_KIT_INVITATION_MANAGEMENT_DENIED,
} from './errors.ts'
import { invitationPageSize, isManualDelivery } from './invitation_input.ts'
import { toInvitation } from './invitation_rows.ts'
import { normalizeScope, encodeScopeColumn } from './invitation_scope.ts'
import { requireUser } from './actor_confirmation.ts'
import { generateToken, hashToken } from './tokens.ts'
import { expiresAt } from './ttl.ts'
import { decodeKeysetCursor, encodeKeysetCursor } from './keyset_cursor.ts'
import type {
  Invitation,
  InvitationPage,
  AccountUser,
  InvitationsListInput,
  InvitationsResendInput,
  InvitationsRevokeInput,
  ManualInvitationDelivery,
  ManualInvitationResult,
  ResolvedConfig,
  Trx,
} from './types.ts'
import type { ServiceDependencies } from './service_dependencies.ts'

function requireInvitationId(value: unknown): asserts value is number {
  if (!Number.isSafeInteger(value) || (value as number) <= 0)
    throw new E_ACCOUNT_KIT_INVALID_INPUT('Invalid invitation id')
}

/** Lock an invitation row and check the actor may manage it. */
async function lockManagedInvitation(
  config: ResolvedConfig,
  trx: Trx,
  actorId: AccountUser['id'],
  invitationId: number,
  scope?: string | null
): Promise<{ actor: AccountUser; invitation: Invitation }> {
  await lockUser(trx, config, actorId)
  const actor = await requireUser(config, actorId, trx)
  // Lock only a row matching the expected scope (when given) before sampling the clock.
  const lockQuery = trx.from('account_invitations').select('id').where('id', invitationId)
  if (scope !== undefined) lockQuery.where('scope', encodeScopeColumn(scope))
  await lockQuery.forUpdate().first()
  const query = trx
    .from('account_invitations')
    .where('id', invitationId)
    .where('expires_at', '>', sqlTimestamp(trx, DateTime.utc()))
  if (scope !== undefined) query.where('scope', encodeScopeColumn(scope))
  const row = await query.forUpdate().first()
  if (!row) throw new E_ACCOUNT_KIT_INVITATION_NOT_FOUND()
  const invitation = toInvitation(row)
  // Exact code-unit check protects against case-insensitive or space-padding DB collations.
  if (scope !== undefined && invitation.scope !== scope)
    throw new E_ACCOUNT_KIT_INVITATION_NOT_FOUND()
  if ((await config.authorize.manageInvitation(actor, { ...invitation }, { trx })) !== true)
    throw new E_ACCOUNT_KIT_INVITATION_MANAGEMENT_DENIED()
  return { actor, invitation }
}

/** Lock an invitation the actor may manage and may still invite to its role. */
async function lockResendable(
  config: ResolvedConfig,
  trx: Trx,
  actorId: AccountUser['id'],
  invitationId: number,
  scope?: string | null
): Promise<Invitation> {
  const { actor, invitation: current } = await lockManagedInvitation(
    config,
    trx,
    actorId,
    invitationId,
    scope
  )
  if ((await config.authorize.invite(actor, current.role, { trx, scope: current.scope })) !== true)
    throw new E_ACCOUNT_KIT_INVITATION_MANAGEMENT_DENIED()
  // The address may have signed up since; acceptance would refuse the new link.
  if (await config.users.findByEmail(current.email, trx))
    throw new E_ACCOUNT_KIT_EMAIL_ALREADY_REGISTERED()
  return current
}

/** @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed. */
export async function resendInvitation(
  deps: ServiceDependencies,
  input: InvitationsResendInput,
  options?: ManualInvitationDelivery
): Promise<Invitation | ManualInvitationResult> {
  const manual = isManualDelivery(options)
  const { actorId, invitationId } = input
  requireInvitationId(invitationId)
  const scope = input.scope === undefined ? undefined : normalizeScope(input.scope)
  await requireUser(deps.config, actorId)
  const token = generateToken(deps.config.tokenSecretLength)
  const operationId = randomUUID()
  // Both permission reads receive a transaction. The first commits before the limiter touches its
  // store; the second protects the row through rotation and catches intervening permission changes.
  const preflight = await transaction(deps.db, (trx) =>
    lockResendable(deps.config, trx, actorId, invitationId, scope)
  )
  await deps.throttler.consume(
    'invitation:resend:actor',
    String(actorId),
    deps.config.invitationThrottle.resendActor
  )
  await deps.throttler.consume(
    'invitation:resend:invitation',
    String(preflight.id),
    deps.config.invitationThrottle.resendInvitation
  )
  // Built before the write, so a failing URL callback leaves the current link valid.
  const manualUrl = manual ? deps.config.urls.invitation(token) : undefined
  const { value: invitation, fault } = await settleCommitted(
    transaction(deps.db, async (trx) => {
      const current = await lockResendable(deps.config, trx, actorId, invitationId, scope)
      const now = DateTime.utc()
      const update = trx
        .from('account_invitations')
        .where('id', current.id)
        .where('expires_at', '>', sqlTimestamp(trx, now))
      if (scope !== undefined) update.where('scope', encodeScopeColumn(scope))
      const changed = await update.update({
        token_hash: hashToken(token),
        expires_at: sqlTimestamp(trx, expiresAt(now, deps.config.expiresIn.invitation)),
        updated_at: sqlTimestamp(trx, now),
      })
      if (countDeletedRowsFromResult(changed) !== 1) throw new E_ACCOUNT_KIT_INVITATION_NOT_FOUND()
      // Re-read the locked row rather than use RETURNING, which MySQL lacks.
      const reload = trx.from('account_invitations').where('id', current.id)
      if (scope !== undefined) reload.where('scope', encodeScopeColumn(scope))
      const updated = await reload.first()
      if (!updated) throw new E_ACCOUNT_KIT_INVITATION_NOT_FOUND()
      const reloaded = toInvitation(updated)
      if (reloaded.scope !== current.scope) throw new E_ACCOUNT_KIT_INVITATION_NOT_FOUND()
      return reloaded
    })
  )

  await finishCommitted(fault, 'Invitation rotated but follow-ups failed', () =>
    postCommit('Invitation follow-up failed', [
      ...(manual
        ? []
        : [
            {
              kind: 'delivery' as const,
              run: () =>
                deps.config.notify.invitationProvision(
                  invitation,
                  deps.config.urls.invitation(token)
                ),
            },
          ]),
      createLifecycleEffect(deps.config, {
        type: 'invitation.resent',
        invitationId: invitation.id,
        operationId,
      }),
    ])
  )
  return manualUrl === undefined ? invitation : { invitation, url: manualUrl }
}

/** @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed. */
export async function revokeInvitation(
  deps: Pick<ServiceDependencies, 'config' | 'db'>,
  input: InvitationsRevokeInput
): Promise<void> {
  const { actorId, invitationId } = input
  requireInvitationId(invitationId)
  const scope = input.scope === undefined ? undefined : normalizeScope(input.scope)
  await requireUser(deps.config, actorId)
  const operationId = randomUUID()
  const { value: revokedId, fault } = await settleCommitted(
    transaction(deps.db, async (trx) => {
      const { invitation } = await lockManagedInvitation(
        deps.config,
        trx,
        actorId,
        invitationId,
        scope
      )
      const remove = trx
        .from('account_invitations')
        .where('id', invitation.id)
        .where('expires_at', '>', sqlTimestamp(trx, DateTime.utc()))
      if (scope !== undefined) remove.where('scope', encodeScopeColumn(scope))
      const deleted = await remove.delete()
      if (countDeletedRowsFromResult(deleted) !== 1) throw new E_ACCOUNT_KIT_INVITATION_NOT_FOUND()
      return invitation.id
    })
  )
  await finishCommitted(fault, 'Invitation revoked but follow-ups failed', () =>
    postCommit('Invitation follow-up failed', [
      createLifecycleEffect(deps.config, {
        type: 'invitation.revoked',
        invitationId: revokedId,
        operationId,
      }),
    ])
  )
}

export async function paginateInvitations(
  deps: Pick<ServiceDependencies, 'config' | 'db'>,
  input: InvitationsListInput
): Promise<InvitationPage> {
  const limit = input.limit ?? invitationPageSize.default
  if (
    !Number.isInteger(limit) ||
    limit < invitationPageSize.minimum ||
    limit > invitationPageSize.maximum
  )
    throw new E_ACCOUNT_KIT_INVALID_INPUT('Invalid invitation page limit')
  const position =
    input.cursor === undefined
      ? null
      : decodeKeysetCursor(input.cursor, 'Invalid invitation cursor')
  const scope = input.scope === undefined ? undefined : normalizeScope(input.scope)
  const actor = await requireUser(deps.config, input.actorId)
  const context = scope === undefined ? {} : { scope }
  if ((await deps.config.authorize.listInvitations(actor, context)) !== true)
    throw new E_ACCOUNT_KIT_AUTHORIZATION()
  const query = deps.db
    .from('account_invitations')
    .where('expires_at', '>', sqlTimestamp(deps.db, DateTime.utc()))
  if (scope !== undefined) query.where('scope', encodeScopeColumn(scope))
  query
    .orderBy('created_at', 'asc')
    .orderBy('id', 'asc')
    .limit(limit + 1)
  if (position) {
    // The cursor carries ISO 8601 UTC; compare in the form this engine stores.
    const createdAt = sqlTimestamp(deps.db, DateTime.fromISO(position.createdAt, { zone: 'utc' }))
    query.where((builder) =>
      builder
        .where('created_at', '>', createdAt)
        .orWhere((nested) => nested.where('created_at', createdAt).where('id', '>', position.id))
    )
  }
  const rows = await query
  const items = rows.slice(0, limit).map(toInvitation)
  const last = rows.length > limit ? rows[limit - 1] : null
  return {
    items,
    // The driver may return a Date or an SQL string; the cursor always carries ISO 8601 UTC.
    nextCursor: last ? encodeKeysetCursor(readIsoTimestamp(last.created_at), last.id) : null,
  }
}
