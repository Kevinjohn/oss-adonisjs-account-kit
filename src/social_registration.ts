import { randomUUID } from 'node:crypto'
import { transaction, isUserEmailUniqueViolation } from './db.ts'
import { finishCommitted, postCommit, settleCommitted } from './effects.ts'
import { emitInvitationAccepted } from './invitation_match.ts'
import { isEmailShaped } from './email.ts'
import { createHandoff } from './social_handoff.ts'
import {
  E_ACCOUNT_KIT_SOCIAL_EMAIL_MISSING,
  E_ACCOUNT_KIT_SOCIAL_IDENTITY_ALREADY_LINKED,
  E_ACCOUNT_KIT_SOCIAL_TRANSACTION_INVALID,
} from './errors.ts'
import { sendSocialActivation } from './social_activation.ts'
import { isIdentityConflict } from './social_callback.ts'
import { consumeState } from './social_transactions.ts'
import {
  requireProviderProfile,
  createAccount,
  lockSocialSignup,
} from './social_account_creation.ts'
import {
  listEnabledSocialProviders,
  type Dependencies,
  type SocialTransactionResult,
} from './social_shared.ts'
import type { SocialCallbackResult, SocialProviderName, Trx } from './types.ts'

/**
 * @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed,
 * including the activation sent after a committed signup.
 */
export async function completeRegistration(
  deps: Dependencies,
  input: {
    continuation: string
    email?: string
    registrationData?: unknown
    admit?: (
      profile: { provider: SocialProviderName; subject: string; email: string },
      trx: Trx
    ) => Promise<void>
  }
): Promise<SocialCallbackResult> {
  let userCreateFailure: unknown
  let settled: Awaited<ReturnType<typeof settleCommitted<SocialTransactionResult>>>
  try {
    settled = await settleCommitted(
      transaction(deps.db, async (trx): Promise<SocialTransactionResult> => {
        userCreateFailure = undefined
        const state = await consumeState(trx, input.continuation)
        if (state.intent !== 'registration') throw new E_ACCOUNT_KIT_SOCIAL_TRANSACTION_INVALID()
        if (!listEnabledSocialProviders(deps.config).includes(state.provider))
          throw new E_ACCOUNT_KIT_SOCIAL_TRANSACTION_INVALID()
        const email = state.email ?? input.email
        if (!email || !isEmailShaped(email)) throw new E_ACCOUNT_KIT_SOCIAL_EMAIL_MISSING()
        const profile = requireProviderProfile({
          subject: state.provider_user_id,
          email,
          emailVerified: state.email_verified,
          name: state.name,
          nickname: state.nickname,
          avatarUrl: state.avatar_url,
        })
        await lockSocialSignup(deps, trx, profile.email!, profile.emailVerified)
        if (await deps.config.users.findByEmail(profile.email!, trx))
          return { result: { kind: 'link_required', status: 'link_required' } }
        const created = await createAccount(
          deps,
          trx,
          state.provider,
          profile,
          input.registrationData,
          input.admit,
          (error) => {
            userCreateFailure = error
          }
        )
        const accepted =
          created.invitationIds.length > 0
            ? { invitationIds: created.invitationIds, userId: created.user.id }
            : undefined
        if (!profile.emailVerified) {
          return {
            result: {
              kind: 'verification_required',
              status: 'new',
              emailVerificationRequired: true,
            },
            unverified: created.user.id,
            accepted,
          }
        }
        return {
          accepted,
          result: {
            kind: 'handoff',
            status: 'new',
            userId: created.user.id,
            handoffCode: await createHandoff(
              trx,
              deps.config,
              created.user,
              created.relation.id,
              state.client_challenge
            ),
          },
        }
      })
    )
  } catch (error) {
    if (isIdentityConflict(error)) throw new E_ACCOUNT_KIT_SOCIAL_IDENTITY_ALREADY_LINKED()
    if (await isUserEmailUniqueViolation(error, deps.config, deps.db)) {
      if (error === userCreateFailure) return { kind: 'link_required', status: 'link_required' }
      throw new E_ACCOUNT_KIT_SOCIAL_TRANSACTION_INVALID()
    }
    throw error
  }
  const { result, unverified, accepted } = settled.value
  await finishCommitted(
    settled.fault,
    'Social registration committed but follow-up failed',
    async () => {
      if (accepted)
        await postCommit(
          'Invitation follow-up failed',
          emitInvitationAccepted(deps.config, accepted.invitationIds, accepted.userId, randomUUID())
        )
      if (unverified && deps.config.enabled.includes('emailVerification')) {
        await sendSocialActivation(deps, unverified)
      }
    }
  )
  return result
}
