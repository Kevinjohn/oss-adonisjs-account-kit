/** Managed handlers for the authentication capability: CSRF token, login, logout and profile read. */
import type { ManagedEndpointName } from './routes.ts'
import type { ManagedHandler } from './managed_types.ts'
import { rememberManagedMethod } from './last_used_method.ts'
import { renderIssuedAccountBody, signInLabel } from './response_helpers.ts'
import { loginValidator } from './validators.ts'

export const authenticationHandlers = {
  'auth.csrf': async ({ context, csrfToken }) => {
    const { response } = context
    response.header('Cache-Control', 'no-store')
    return response.ok({ csrfToken })
  },
  /** @throws {AggregateError} If work and its transaction or credential cleanup both fail, or multiple cleanup steps fail. */
  'auth.login': async ({ route, context, kit, options, methodsEnabled, representIssued }) => {
    const { request, response } = context
    // The body can carry a bearer token; no cache may keep it.
    response.header('Cache-Control', 'no-store')
    const { email, password } = await request.validateUsing(loginValidator)
    const result = await kit.authentication.login(
      { email, password, clientKey: request.ip(), sessionLabel: signInLabel(context) },
      options.guard.forRequest(context)
    )
    if (methodsEnabled)
      await rememberManagedMethod(context, route.name, 'password', options.extensions?.social)
    return response.ok(await renderIssuedAccountBody({ options, representIssued }, result))
  },
  /**
   * A tracked sign-in whose row was deleted but whose browser session or token could not be ended
   * answers 202 `{ committed: true }` (the dispatcher logs the failure category): the sign-in is
   * revoked, and the leftover session no longer authenticates because its handle has no row.
   *
   * @throws {AggregateError} If tracked sign-in deletion and transaction cleanup fail before a commit is confirmed.
   */
  'account.credential.revoke': async ({ context, kit, options, accountInput }) => {
    await kit.authentication.revokeCredential(
      options.guard.forRequest(context),
      await options.guard.credentialForRevocation?.(context),
      accountInput
    )
    return context.response.noContent()
  },
  'account.profile.show': async ({ context, account, represent }) =>
    context.response.ok({ account: await represent(account!) }),
} satisfies Partial<Record<ManagedEndpointName, ManagedHandler>>
