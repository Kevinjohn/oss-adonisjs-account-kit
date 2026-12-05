/** Managed handlers for the password reset capability: request, link inspection and completion. */
import type { ManagedEndpointName } from './routes.ts'
import type { ManagedHandler } from './managed_types.ts'
import {
  sendInvalidProofResponse,
  sendPasswordRulesErrorResponse,
  reportCommittedFailure,
  translate,
} from './response_helpers.ts'
import {
  newPasswordValidator,
  passwordResetRequestValidator,
  proofTokenValidator,
} from './validators.ts'

export const passwordResetHandlers = {
  /** @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed. */
  'auth.passwordReset.request': async ({ route, context, kit }) => {
    const { request, response } = context
    const { email } = await request.validateUsing(passwordResetRequestValidator)
    try {
      await kit.passwordReset.request({ email, clientKey: request.ip() })
    } catch (error) {
      if (!reportCommittedFailure(context, route.name, error)) throw error
    }
    return response.accepted({
      message: translate(
        context,
        'account_kit.password_reset_requested',
        'If the account exists, instructions will be sent.'
      ),
    })
  },
  'auth.passwordReset.inspect': async ({ context, kit, options }) => {
    const { token } = await context.request.validateUsing(proofTokenValidator, {
      data: context.request.body(),
    })
    return (await kit.passwordReset.inspect({ token }))
      ? context.response.ok({ valid: true })
      : sendInvalidProofResponse(context, 'password', options.extensions?.message)
  },
  /** @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed. */
  'auth.passwordReset.complete': async ({ context, kit }) => {
    const { request, response } = context
    const { token, password } = await request.validateUsing(newPasswordValidator, {
      data: request.body(),
    })
    if (!kit.managedHttp.passwordAllowed(password))
      return sendPasswordRulesErrorResponse(context, 'password')
    await kit.passwordReset.reset({ token, password })
    return response.ok({ reset: true })
  },
} satisfies Partial<Record<ManagedEndpointName, ManagedHandler>>
