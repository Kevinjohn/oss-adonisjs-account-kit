// Profile fields and transitions that issue activation or email-change proofs.
import { randomUUID } from 'node:crypto'
import { sqlTimestamp } from './timestamps.ts'
import { DateTime } from 'luxon'
import { accountAddressState } from './account_projection.ts'
import { expectedActivationProof } from './email_verification_proof.ts'
import { isUserEmailUniqueViolation, transaction } from './db.ts'
import {
  finishCommitted,
  createLifecycleEffect,
  postCommit,
  settleCommitted,
  type PostCommitEffect,
} from './effects.ts'
import { isEmailShaped, normalizeEmail } from './email.ts'
import {
  E_ACCOUNT_KIT_EMAIL_ALREADY_REGISTERED,
  E_ACCOUNT_KIT_INVALID_INPUT,
  isCommittedFailure,
  type E_ACCOUNT_KIT_POST_COMMIT,
} from './errors.ts'
import { mapRegistrationFields } from './registration_fields.ts'
import { clearRecoveryTokens } from './credential_cleanup.ts'
import { confirmActor, requireUser } from './actor_confirmation.ts'
import { generateToken, hashToken } from './tokens.ts'
import { isRecentIssue, reopenResendOnFailure } from './token_reuse.ts'
import { expiresAt } from './ttl.ts'
import { invalidateChangedCredentials, revision } from './credential_revision.ts'
import type {
  AccountUser,
  RequestEmailChangeInput,
  UpdateProfileInput,
  UpdateProfileResult,
} from './types.ts'
import type { ServiceDependencies } from './service_dependencies.ts'

type ProfileUpdateOutcome =
  | { kind: 'saved'; user: AccountUser }
  | { kind: 'activation_reissued'; user: AccountUser }
  | { kind: 'activation_corrected'; user: AccountUser; revision?: string | null }
  | { kind: 'email_change_requested'; user: AccountUser; email: string }

/** @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed. */
export async function requestEmailChange(
  deps: ServiceDependencies,
  input: RequestEmailChangeInput
): Promise<void> {
  await updateProfile(deps, {
    actorId: input.actorId,
    currentPassword: input.currentPassword,
    recentProof: input.recentProof,
    email: input.newEmail,
  })
}

/** @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed. */
export async function updateProfile(
  deps: ServiceDependencies,
  input: UpdateProfileInput
): Promise<UpdateProfileResult> {
  const hasRegistrationData = Object.hasOwn(input, 'registrationData')
  if (input.email === undefined && !hasRegistrationData)
    throw new E_ACCOUNT_KIT_INVALID_INPUT('Profile update is empty')
  if (input.email !== undefined && !isEmailShaped(input.email))
    throw new E_ACCOUNT_KIT_INVALID_INPUT('Invalid email')
  const newEmail = input.email === undefined ? undefined : normalizeEmail(input.email)
  const registrationData = hasRegistrationData
    ? await mapRegistrationFields(deps.config, input.registrationData)
    : undefined
  await deps.throttler.consume('identity:user', String(input.actorId), deps.config.throttle)

  const token = generateToken(deps.config.tokenSecretLength)
  const operationId = randomUUID()
  let outcome: ProfileUpdateOutcome
  let fault: InstanceType<typeof E_ACCOUNT_KIT_POST_COMMIT> | undefined
  try {
    ;({ value: outcome, fault } = await settleCommitted(
      transaction(deps.db, async (trx): Promise<ProfileUpdateOutcome> => {
        const current = await confirmActor(deps.config, trx, {
          actorId: input.actorId,
          currentPassword: input.currentPassword,
          recentProof: input.recentProof,
          purpose: 'email_change',
        })
        if (registrationData !== undefined) {
          if (!deps.config.users.updateRegistrationData)
            throw new E_ACCOUNT_KIT_INVALID_INPUT(
              'Profile fields are not supported by the user adapter'
            )
          await deps.config.users.updateRegistrationData(current.id, registrationData, trx)
        }
        const address = accountAddressState(current)
        const sameAddress = newEmail === address.email
        if (newEmail === undefined || (sameAddress && !expectedActivationProof(current))) {
          if (sameAddress && address.kind === 'active_pending_email_change') {
            await deps.config.users.setUnverifiedEmail(current.id, null, trx)
            await clearRecoveryTokens(trx, current.id, ['email_verification_tokens'])
          }
          return { kind: 'saved', user: await requireUser(deps.config, current.id, trx) }
        }
        if (!sameAddress && (await deps.config.users.findByEmail(newEmail, trx)))
          throw new E_ACCOUNT_KIT_EMAIL_ALREADY_REGISTERED()

        const now = DateTime.utc()
        const activation = sameAddress || address.kind === 'inactive_unclaimed'
        const corrected = activation && !sameAddress
        const proof = {
          purpose: activation ? 'activation' : 'email_change',
          email: newEmail,
          currentEmail: activation ? newEmail : address.email,
        }
        if (
          sameAddress ||
          (address.kind === 'active_pending_email_change' && address.pendingEmail === newEmail)
        ) {
          const previous = await trx
            .from('email_verification_tokens')
            .select('created_at', 'expires_at', 'email', 'current_email', 'purpose')
            .where('tokenable_id', current.id)
            .first()
          if (isRecentIssue(previous, proof, now))
            return { kind: 'saved', user: await requireUser(deps.config, current.id, trx) }
        }

        if (corrected) {
          await deps.config.users.setEmail(current.id, newEmail, trx)
          await clearRecoveryTokens(trx, current.id, ['password_reset_tokens'])
        }
        if (!sameAddress) await deps.config.users.setUnverifiedEmail(current.id, newEmail, trx)
        const ttl = activation
          ? deps.config.expiresIn.emailVerification
          : deps.config.expiresIn.emailChange
        await trx
          .table('email_verification_tokens')
          .insert({
            tokenable_id: current.id,
            email: proof.email,
            current_email: proof.currentEmail,
            purpose: proof.purpose,
            hash: hashToken(token),
            expires_at: sqlTimestamp(trx, expiresAt(now, ttl)),
            created_at: sqlTimestamp(trx, now),
          })
          .onConflict('tokenable_id')
          .merge(['email', 'current_email', 'purpose', 'hash', 'expires_at', 'created_at'])

        const user = await requireUser(deps.config, current.id, trx)
        if (!activation) return { kind: 'email_change_requested', user, email: newEmail }
        if (!corrected) return { kind: 'activation_reissued', user }

        await invalidateChangedCredentials(
          trx,
          deps.config,
          user,
          { operation: 'email_change', operationId, userId: user.id },
          input.keepCurrent
        )
        return {
          kind: 'activation_corrected',
          user: await requireUser(deps.config, current.id, trx),
          ...(input.keepCurrent && deps.config.authentication
            ? { revision: await revision(trx, deps.config, current.id) }
            : {}),
        }
      })
    ))
  } catch (error) {
    if (await isUserEmailUniqueViolation(error, deps.config, deps.db))
      throw new E_ACCOUNT_KIT_EMAIL_ALREADY_REGISTERED()
    throw error
  }
  if (outcome.kind === 'saved') {
    if (fault) throw fault
    return outcome.user
  }

  const { user } = outcome
  const context = { operation: 'email_change' as const, operationId, userId: user.id }
  const effects: PostCommitEffect[] = [
    {
      kind: 'delivery',
      run: () =>
        reopenResendOnFailure(deps.db, token, () =>
          outcome.kind === 'email_change_requested'
            ? deps.config.notify.emailChangeProvision(
                user,
                outcome.email,
                deps.config.urls.emailChange(token)
              )
            : deps.config.notify.accountActivationProvision(
                user,
                deps.config.urls.emailVerification(token)
              )
        ),
    },
  ]
  if (outcome.kind === 'activation_corrected') {
    effects.unshift({
      kind: 'observer',
      run: () => deps.config.onCredentialsChanged?.(user, context),
    })
    effects.push(
      createLifecycleEffect(deps.config, {
        type: 'registration.email_corrected',
        userId: user.id,
        operationId,
      })
    )
  }
  if (outcome.kind === 'email_change_requested')
    effects.push(
      createLifecycleEffect(deps.config, {
        type: 'email_change.requested',
        userId: user.id,
        operationId,
      })
    )

  const committedRevision = outcome.kind === 'activation_corrected' ? outcome.revision : undefined
  try {
    await finishCommitted(fault, 'Email change committed but follow-ups failed', () =>
      postCommit('Email change follow-up failed', effects)
    )
  } catch (error) {
    if (committedRevision !== undefined && isCommittedFailure(error))
      error.revision = committedRevision
    throw error
  }
  return committedRevision === undefined ? user : { ...user, revision: committedRevision }
}
