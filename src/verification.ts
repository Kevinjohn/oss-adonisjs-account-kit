import { randomUUID } from 'node:crypto'
import { sqlTimestamp } from './timestamps.ts'
import { invalidateChangedCredentials } from './credential_revision.ts'
import { hasConfirmedAddress } from './account_projection.ts'
import { expectedActivationProof, type EmailVerificationRow } from './email_verification_proof.ts'
import { DateTime } from 'luxon'
import { consumeUserToken, lockUser, transaction } from './db.ts'
import {
  deliver,
  finishCommitted,
  createLifecycleEffect,
  postCommit,
  settleCommitted,
} from './effects.ts'
import {
  E_ACCOUNT_KIT_INVALID_INPUT,
  E_ACCOUNT_KIT_INVALID_TOKEN,
  E_ACCOUNT_KIT_UNVERIFIED_EMAIL,
} from './errors.ts'
import { emitInvitationAccepted } from './invitation_match.ts'
import { isPasswordAllowed } from './password.ts'
import { screenAccountEmail, screenPasswordLocally } from './password_screening.ts'
import { screenBreachedPassword } from './breached_password.ts'
import { preparePassword, storePassword } from './password_hashing.ts'
import { generateToken, hashToken, isTokenShaped } from './tokens.ts'
import { isRecentIssue, reopenResendOnFailure } from './token_reuse.ts'
import { expiresAt } from './ttl.ts'
import type {
  AccountUser,
  VerificationCompleteInput,
  VerificationInspectInput,
  VerificationSendInput,
} from './types.ts'
import type { ServiceDependencies } from './service_dependencies.ts'
import { activateClaim, activationMatches } from './activation_claim.ts'

export { completeActivationByHash } from './activation_claim.ts'

export async function inspectVerification(
  deps: Pick<ServiceDependencies, 'config' | 'db'>,
  input: VerificationInspectInput
): Promise<boolean> {
  if (!isTokenShaped(input.token)) return false
  const proof = await deps.db
    .from('email_verification_tokens')
    .select('tokenable_id', 'email', 'current_email', 'purpose')
    .where('hash', hashToken(input.token))
    .where('expires_at', '>', sqlTimestamp(deps.db, DateTime.utc()))
    .first()
  if (!proof || proof.purpose !== 'activation') return false
  const user = await deps.config.users.findById(proof.tokenable_id)
  return user !== null && activationMatches(proof, user)
}

function activationProofForSend(user: AccountUser) {
  const proof = expectedActivationProof(user)
  // The pending change occupies the single proof row even when the sign-in address is unconfirmed.
  if (!proof && !hasConfirmedAddress(user)) throw new E_ACCOUNT_KIT_UNVERIFIED_EMAIL()
  return proof
}

/** @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed. */
export async function sendVerification(
  deps: ServiceDependencies,
  input: VerificationSendInput
): Promise<'sent' | 'already_verified'> {
  const user = await deps.config.users.findById(input.userId)
  if (!user) throw new E_ACCOUNT_KIT_INVALID_INPUT('Unknown user')
  const activation = activationProofForSend(user)
  if (!activation) return 'already_verified'
  await deps.throttler.consume('verification:user', String(user.id), deps.config.throttle)
  const recent = await deps.db
    .from('email_verification_tokens')
    .select('created_at', 'expires_at', 'purpose', 'email', 'current_email')
    .where('tokenable_id', user.id)
    .first()
  if (isRecentIssue(recent, { ...activation, currentEmail: activation.email }, DateTime.utc()))
    return 'sent'
  const token = generateToken(deps.config.tokenSecretLength)
  const { value: outcome, fault } = await settleCommitted(
    transaction(deps.db, async (trx) => {
      await lockUser(trx, deps.config, user.id)
      const current = await deps.config.users.findById(user.id, trx)
      const proof = current && activationProofForSend(current)
      if (!current || !proof) return { kind: 'already_verified' } as const
      const now = DateTime.utc()
      const previous = await trx
        .from('email_verification_tokens')
        .select('created_at', 'expires_at', 'purpose', 'email', 'current_email')
        .where('tokenable_id', current.id)
        .first()
      if (isRecentIssue(previous, { ...proof, currentEmail: proof.email }, now))
        return { kind: 'reused' } as const
      await trx
        .table('email_verification_tokens')
        .insert({
          tokenable_id: current.id,
          email: proof.email,
          current_email: current.email,
          purpose: 'activation',
          hash: hashToken(token),
          expires_at: sqlTimestamp(trx, expiresAt(now, deps.config.expiresIn.emailVerification)),
          created_at: sqlTimestamp(trx, now),
        })
        .onConflict('tokenable_id')
        .merge(['email', 'current_email', 'purpose', 'hash', 'expires_at', 'created_at'])
      return { kind: 'issued', user: current } as const
    })
  )
  if (outcome.kind !== 'issued') {
    if (fault) throw fault
    return outcome.kind === 'reused' ? 'sent' : 'already_verified'
  }
  await finishCommitted(fault, 'Verification issued but follow-up failed', () =>
    reopenResendOnFailure(deps.db, token, () =>
      deliver('Verification notification failed', () =>
        deps.config.notify.accountActivationProvision(
          outcome.user,
          deps.config.urls.emailVerification(token)
        )
      )
    )
  )
  return 'sent'
}

/** @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed. */
export async function completeVerification(
  deps: Pick<ServiceDependencies, 'config' | 'db'>,
  input: VerificationCompleteInput
): Promise<'verified'> {
  if (deps.config.emailVerification.completionMode === 'confirm-only') {
    if (input.password !== undefined)
      throw new E_ACCOUNT_KIT_INVALID_INPUT(
        'Password is not accepted in confirm-only verification mode'
      )
    if (!isTokenShaped(input.token)) throw new E_ACCOUNT_KIT_INVALID_TOKEN()
    const operationId = randomUUID()
    const { value: claimed, fault } = await settleCommitted(
      transaction(deps.db, async (trx) => {
        const { user } = await consumeUserToken<EmailVerificationRow>(
          trx,
          deps.config,
          'email_verification_tokens',
          input.token,
          activationMatches
        )
        if (!user.hasPassword)
          throw new E_ACCOUNT_KIT_INVALID_INPUT(
            'Account requires a password or provider confirmation to complete verification'
          )
        const invitationIds = await activateClaim(trx, deps.config, user)
        return { userId: user.id, invitationIds }
      })
    )
    await finishCommitted(fault, 'Verification committed but follow-up failed', () =>
      postCommit('Verification follow-up failed', [
        createLifecycleEffect(deps.config, {
          type: 'verification.completed',
          userId: claimed.userId,
          operationId,
        }),
        ...emitInvitationAccepted(deps.config, claimed.invitationIds, claimed.userId, operationId),
      ])
    )
    return 'verified'
  }
  const newPassword = input.password
  const policy = deps.config.passwordPolicy
  if (!isPasswordAllowed(newPassword, policy))
    throw new E_ACCOUNT_KIT_INVALID_INPUT('Invalid password')
  if (!isTokenShaped(input.token)) throw new E_ACCOUNT_KIT_INVALID_TOKEN()
  screenPasswordLocally(newPassword, policy, input.contextWords, 'password')
  await screenBreachedPassword(newPassword, policy.breached, 'password')
  const operationId = randomUUID()
  const password = await preparePassword(deps.config.users, newPassword)
  const { value: claimed, fault } = await settleCommitted(
    transaction(deps.db, async (trx) => {
      const { user } = await consumeUserToken<EmailVerificationRow>(
        trx,
        deps.config,
        'email_verification_tokens',
        input.token,
        activationMatches
      )
      screenAccountEmail(newPassword, user.email, policy, 'password')
      await storePassword(deps.config.users, user.id, password, trx)
      const invitationIds = await activateClaim(trx, deps.config, user)
      const reloaded = await deps.config.users.findById(user.id, trx)
      if (!reloaded) throw new E_ACCOUNT_KIT_INVALID_TOKEN()
      await invalidateChangedCredentials(trx, deps.config, reloaded, {
        operation: 'registration_claim',
        operationId,
        userId: user.id,
      })
      return { user: reloaded, invitationIds }
    })
  )
  const claimedUser = claimed.user
  await finishCommitted(fault, 'Verification committed but follow-up failed', () =>
    postCommit('Verification follow-up failed', [
      {
        kind: 'observer',
        run: () =>
          deps.config.onCredentialsChanged?.(claimedUser, {
            operation: 'registration_claim',
            operationId,
            userId: claimedUser.id,
          }),
      },
      createLifecycleEffect(deps.config, {
        type: 'verification.completed',
        userId: claimedUser.id,
        operationId,
      }),
      ...emitInvitationAccepted(deps.config, claimed.invitationIds, claimedUser.id, operationId),
    ])
  )
  return 'verified'
}
