// Password change: confirms the actor, sets the new password and ends older credentials.
import { randomUUID } from 'node:crypto'
import { accountAddressState } from './account_projection.ts'
import { invalidateChangedCredentials, revision } from './credential_revision.ts'
import { transaction } from './db.ts'
import { finishCommitted, createLifecycleEffect, postCommit, settleCommitted } from './effects.ts'
import { E_ACCOUNT_KIT_INVALID_INPUT } from './errors.ts'
import { isPasswordAllowed } from './password.ts'
import { screenAccountEmail, screenPasswordLocally } from './password_screening.ts'
import { screenBreachedPassword } from './breached_password.ts'
import { rememberPasswordChangeRevision } from './password_change_revision.ts'
import { preparePassword, storePassword } from './password_hashing.ts'
import { clearRecoveryTokens } from './credential_cleanup.ts'
import { confirmActor, requireUser } from './actor_confirmation.ts'
import type { ChangePasswordInput } from './types.ts'
import type { ServiceDependencies } from './service_dependencies.ts'

/** @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed. */
export async function changePassword(
  deps: ServiceDependencies,
  input: ChangePasswordInput
): Promise<{ revision: string | null }> {
  const newPassword = input.newPassword
  const policy = deps.config.passwordPolicy
  if (!isPasswordAllowed(newPassword, policy))
    throw new E_ACCOUNT_KIT_INVALID_INPUT('Invalid new password')

  screenPasswordLocally(newPassword, policy, input.contextWords, 'newPassword')

  await deps.throttler.consume('identity:user', String(input.actorId), deps.config.throttle)
  await screenBreachedPassword(newPassword, policy.breached, 'newPassword')
  const operationId = randomUUID()
  const password = await preparePassword(deps.config.users, newPassword)
  const { value: changed, fault } = await settleCommitted(
    transaction(deps.db, async (trx) => {
      const actor = await confirmActor(deps.config, trx, {
        actorId: input.actorId,
        currentPassword: input.currentPassword,
        recentProof: input.recentProof,
        purpose: 'password_change',
      })
      screenAccountEmail(newPassword, actor.email, policy, 'newPassword')
      await storePassword(deps.config.users, actor.id, password, trx)
      const address = accountAddressState(actor)
      if (address.kind === 'active_pending_email_change')
        await deps.config.users.setUnverifiedEmail(actor.id, null, trx)
      await clearRecoveryTokens(trx, actor.id, ['password_reset_tokens'])
      const verificationProofs = trx
        .from('email_verification_tokens')
        .where('tokenable_id', actor.id)
      if (address.kind === 'inactive_unclaimed' || address.kind === 'active_unconfirmed')
        verificationProofs.whereNot('purpose', 'activation')
      await verificationProofs.delete()
      const reloaded = await requireUser(deps.config, actor.id, trx)
      await invalidateChangedCredentials(
        trx,
        deps.config,
        reloaded,
        { operation: 'password_change', operationId, userId: reloaded.id },
        input.keepCurrent
      )
      const stamp = deps.config.authentication ? await revision(trx, deps.config, actor.id) : null
      return { user: reloaded, revision: stamp }
    })
  )
  const user = changed.user

  const context = { operation: 'password_change' as const, operationId, userId: user.id }
  try {
    await finishCommitted(fault, 'Credentials changed but follow-ups failed', () =>
      postCommit('Credentials changed but a follow-up failed', [
        { kind: 'observer', run: () => deps.config.onCredentialsChanged?.(user, context) },
        { kind: 'delivery', run: () => deps.config.notify.passwordChanged(user, context) },
        createLifecycleEffect(deps.config, {
          type: 'password.changed',
          userId: user.id,
          operationId,
        }),
      ])
    )
  } catch (error) {
    // The change committed: the caller still needs the revision to keep its own session.
    rememberPasswordChangeRevision(error, changed.revision)
    throw error
  }
  return { revision: changed.revision }
}
