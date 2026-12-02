/** Managed handlers for the email verification capability: link inspection, completion and resend. */
import type { ManagedEndpointName } from './routes.ts'
import type { ManagedHandler } from './managed_types.ts'
import { sendInvalidProofResponse, sendPasswordRulesErrorResponse } from './response_helpers.ts'
import { newPasswordValidator } from './validators.ts'

export const emailVerificationHandlers = {
  'auth.emailVerification.inspect': async ({ context, kit, options }) =>
    (await kit.emailVerification.inspect({ token: context.params.token }))
      ? context.response.ok({ valid: true })
      : sendInvalidProofResponse(context, 'email', options.extensions?.message),
  /** @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed. */
  'auth.emailVerification.complete': async ({ context, kit }) => {
    const { request, response, params } = context
    if (kit.managedHttp.emailVerificationCompletionMode === 'confirm-only') {
      const password = request.input('password')
      await kit.emailVerification.complete({
        token: params.token,
        ...(password !== undefined ? { password } : {}),
      })
      return response.ok({ verified: true })
    }
    const { password } = await request.validateUsing(newPasswordValidator)
    if (!kit.managedHttp.passwordAllowed(password))
      return sendPasswordRulesErrorResponse(context, 'password')
    await kit.emailVerification.complete({ token: params.token, password })
    return response.ok({ verified: true })
  },
  /** @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed. */
  'account.emailVerification.send': async ({ context, kit, actorId }) => {
    const result = await kit.emailVerification.send({ userId: actorId! })
    return context.response.ok({ result })
  },
} satisfies Partial<Record<ManagedEndpointName, ManagedHandler>>
