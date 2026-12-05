/** Managed handlers for the invitations capability: public inspect/accept and actor send/list/resend/revoke. */
import type { ManagedEndpointName } from './routes.ts'
import type { ManagedHandler } from './managed_types.ts'
import { requirePositiveId } from './positive_id.ts'
import { buildAccountProjection } from '../account_projection.ts'
import { sendInvalidProofResponse, sendPasswordRulesErrorResponse } from './response_helpers.ts'
import {
  invitationAcceptValidator,
  invitationListValidator,
  invitationSendValidator,
  proofTokenValidator,
} from './validators.ts'

export const invitationHandlers = {
  'auth.invitation.inspect': async ({ context, kit, options }) => {
    const { token } = await context.request.validateUsing(proofTokenValidator, {
      data: context.request.body(),
    })
    const preview = await kit.invitations.inspect({ token })
    return preview
      ? context.response.ok(preview)
      : sendInvalidProofResponse(context, 'invitation', options.extensions?.message)
  },
  /** @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed. */
  'auth.invitation.accept': async ({ context, kit, options, representIssued }) => {
    const { request, response } = context
    let token: string
    let password: string
    let registrationData: unknown
    if (options.extensions?.invitationAcceptance) {
      // Enforce body-only proof extraction in code regardless of how the custom validator reads input.
      ;({ token } = await request.validateUsing(proofTokenValidator, { data: request.body() }))
      const input = await options.extensions.invitationAcceptance.validate(context)
      password = input.password
      registrationData = 'registrationData' in input ? input.registrationData : undefined
    } else {
      const input = await request.validateUsing(invitationAcceptValidator, { data: request.body() })
      token = input.token
      password = input.password
      registrationData = 'registrationData' in input ? input.registrationData : undefined
    }
    if (!kit.managedHttp.passwordAllowed(password))
      return sendPasswordRulesErrorResponse(context, 'password')
    const user = await kit.invitations.accept({ token, password, registrationData })
    return response.created({ account: await representIssued(buildAccountProjection(user)) })
  },
  /** @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed. */
  'account.invitation.send': async ({ context, kit, actorId }) => {
    const { email, role, scope } = await context.request.validateUsing(invitationSendValidator)
    const invitation = await kit.invitations.send({ actorId: actorId!, email, role, scope })
    return context.response.created({ id: invitation.id })
  },
  'account.invitation.list': async ({ context, kit, actorId }) => {
    const { limit, cursor, scope } = await context.request.validateUsing(invitationListValidator)
    return context.response.ok(
      await kit.invitations.list({ actorId: actorId!, limit, cursor, scope })
    )
  },
  /** @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed. */
  'account.invitation.resend': async ({ context, kit, actorId }) => {
    const invitation = await kit.invitations.resend({
      actorId: actorId!,
      invitationId: requirePositiveId(context.params.id, 'invitation'),
    })
    return context.response.ok({ id: invitation.id })
  },
  /** @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed. */
  'account.invitation.revoke': async ({ context, kit, actorId }) => {
    await kit.invitations.revoke({
      actorId: actorId!,
      invitationId: requirePositiveId(context.params.id, 'invitation'),
    })
    return context.response.noContent()
  },
} satisfies Partial<Record<ManagedEndpointName, ManagedHandler>>
