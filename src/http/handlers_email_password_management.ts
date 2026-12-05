/** Managed handlers for the email and password management capability: email change, profile, password. */
import type { ManagedEndpointName } from './routes.ts'
import type { ManagedHandler } from './managed_types.ts'
import { E_ACCOUNT_KIT_POST_COMMIT, isCommittedFailure } from '../errors.ts'
import type { HttpContext } from '@adonisjs/core/http'
import type { AuthenticationGuard } from '../types.ts'
import { buildAccountProjection } from '../account_projection.ts'
import { passwordChangeRevision } from '../password_change_revision.ts'
import {
  logRecoveryDiagnostic,
  sendInvalidProofResponse,
  sendPasswordRulesErrorResponse,
} from './response_helpers.ts'
import {
  passwordChangeValidator,
  profileUpdateValidator,
  proofTokenValidator,
} from './validators.ts'

async function refreshCommittedSession(
  context: HttpContext,
  route: ManagedEndpointName,
  guard: AuthenticationGuard<unknown>,
  revision: string | null | undefined,
  priorFailure = false
): Promise<void> {
  if (revision === undefined || guard.strategy !== 'session') return
  try {
    await guard.refresh?.(revision)
  } catch (cause) {
    if (!priorFailure)
      throw new E_ACCOUNT_KIT_POST_COMMIT('Session refresh failed after commit', { cause })
    logRecoveryDiagnostic(context, route, 'session_refresh_failed')
  }
}

export const emailPasswordManagementHandlers = {
  'auth.emailChange.inspect': async ({ context, kit, options }) => {
    const { token } = await context.request.validateUsing(proofTokenValidator, {
      data: context.request.body(),
    })
    return (await kit.emailPasswordManagement.inspectEmailChange({ token }))
      ? context.response.ok({ valid: true })
      : sendInvalidProofResponse(context, 'email', options.extensions?.message)
  },
  /** @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed. */
  'auth.emailChange.complete': async ({ context, kit, representIssued }) => {
    const { token } = await context.request.validateUsing(proofTokenValidator, {
      data: context.request.body(),
    })
    const user = await kit.emailPasswordManagement.completeEmailChange({ token })
    return context.response.ok({ account: await representIssued(buildAccountProjection(user)) })
  },
  /** @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed. */
  'account.profile.update': async ({
    route,
    context,
    kit,
    options,
    actorId,
    accountInput,
    representIssued,
  }) => {
    const { request, response } = context
    const input = options.extensions?.profile
      ? await options.extensions.profile.validate(context)
      : await request.validateUsing(profileUpdateValidator)
    const guard = options.guard.forRequest(context)
    // A new address on an account that is not yet active advances the credential revision; the
    // caller keeps this sign-in, so a session stores the revision the correction committed.
    const user = await kit.emailPasswordManagement
      .updateProfile({
        actorId: actorId!,
        currentPassword: input.currentPassword,
        recentProof: input.recentProof,
        email: input.email,
        ...('registrationData' in input ? { registrationData: input.registrationData } : {}),
        keepCurrent: {
          ...(accountInput?.sessionHandle === undefined
            ? {}
            : { sessionHandle: accountInput.sessionHandle }),
          ...(accountInput?.tokenId === undefined ? {} : { tokenId: accountInput.tokenId }),
        },
      })
      .catch(async (error: unknown) => {
        // The correction committed; only a follow-up or its message failed.
        if (isCommittedFailure(error))
          await refreshCommittedSession(context, route.name, guard, error.revision, true)
        throw error
      })
    await refreshCommittedSession(context, route.name, guard, user.revision)
    return response.ok({ account: await representIssued(buildAccountProjection(user)) })
  },
  /** @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed. */
  'account.password.change': async ({ route, context, kit, options, actorId, accountInput }) => {
    const { request, response } = context
    const { currentPassword, recentProof, newPassword } =
      await request.validateUsing(passwordChangeValidator)
    if (!kit.managedHttp.passwordAllowed(newPassword))
      return sendPasswordRulesErrorResponse(context, 'newPassword')
    const guard = options.guard.forRequest(context)
    const { revision } = await kit.emailPasswordManagement
      .changePassword({
        actorId: actorId!,
        currentPassword,
        recentProof,
        newPassword,
        keepCurrent: {
          ...(accountInput?.sessionHandle === undefined
            ? {}
            : { sessionHandle: accountInput.sessionHandle }),
          ...(accountInput?.tokenId === undefined ? {} : { tokenId: accountInput.tokenId }),
        },
      })
      .catch(async (error: unknown) => {
        // A follow-up failed after commit: keep this session on the new revision, then report it.
        const committed = passwordChangeRevision(error)
        await refreshCommittedSession(context, route.name, guard, committed, true)
        throw error
      })
    await refreshCommittedSession(context, route.name, guard, revision)
    return response.ok({ changed: true })
  },
} satisfies Partial<Record<ManagedEndpointName, ManagedHandler>>
