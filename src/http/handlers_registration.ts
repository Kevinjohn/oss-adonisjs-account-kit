/** Managed handler for the registration capability: public signup followed by login. */
import { E_ACCOUNT_KIT_EMAIL_ALREADY_REGISTERED } from '../errors.ts'
import type { CurrentAccount } from '../types.ts'
import type { ManagedEndpointName } from './routes.ts'
import type { ManagedHandler, ManagedRequest } from './managed_types.ts'
import {
  renderIssuedAccountBody,
  sendPasswordRulesErrorResponse,
  logRecoveryDiagnostic,
  reportCommittedFailure,
  sendRuleViolationResponse,
  signInLabel,
  translate,
} from './response_helpers.ts'
import { signupValidator } from './validators.ts'
import { rememberManagedMethod } from './last_used_method.ts'

/** @throws {AggregateError} If registration transaction work and cleanup fail before a commit is confirmed. */
async function signUp<Credential>({
  route,
  context,
  kit,
  options,
  representIssued,
  methodsEnabled,
}: ManagedRequest<Credential>): Promise<unknown> {
  const { request, response } = context
  // The body can carry a bearer token; no cache may keep it.
  response.header('Cache-Control', 'no-store')
  const registration = options.extensions?.registration
  const admit = registration?.admit
  const hideAccountExistence = registration?.hideAccountExistence === true
  kit.managedHttp.assertPublicRegistration(typeof admit === 'function')
  await kit.managedHttp.consume({ endpoint: route.name, clientKey: request.ip() })
  const input = registration?.validate
    ? await registration.validate(context)
    : await request.validateUsing(signupValidator)
  if (input.password !== undefined && !kit.managedHttp.passwordAllowed(input.password))
    return sendPasswordRulesErrorResponse(context, 'password')
  try {
    const signup = {
      email: input.email,
      password: input.password,
      registrationData: 'registrationData' in input ? input.registrationData : undefined,
    }
    if (registration && admit)
      await kit.registration.register(signup, (candidate, trx) =>
        admit.call(registration, candidate, trx, context)
      )
    else await kit.registration.register(signup)
  } catch (error) {
    if (error instanceof E_ACCOUNT_KIT_EMAIL_ALREADY_REGISTERED) {
      if (!hideAccountExistence)
        return sendRuleViolationResponse(
          context,
          'email',
          'unique',
          'The email has already been taken.'
        )
      context.logger?.info(
        { operation: route.name, outcome: 'already_registered' },
        'Managed signup did not create an account'
      )
    } else if (!reportCommittedFailure(context, route.name, error)) throw error
  }
  if (hideAccountExistence)
    return response.accepted({
      message: translate(
        context,
        'account_kit.registration.accepted',
        'If a new account can be created, check your email for an activation link.'
      ),
    })
  if (input.password === undefined)
    return response.created({ registered: true, authenticated: false })
  let result: { account: CurrentAccount; credential: Credential }
  try {
    result = await kit.authentication.login(
      {
        email: input.email,
        password: input.password,
        clientKey: request.ip(),
        sessionLabel: signInLabel(context),
      },
      options.guard.forRequest(context)
    )
  } catch (error) {
    logRecoveryDiagnostic(context, route.name, 'authentication_failed', error)
    return response.created({ registered: true, authenticated: false })
  }
  if (methodsEnabled)
    await rememberManagedMethod(context, route.name, 'password', options.extensions?.social)
  return response.created(await renderIssuedAccountBody({ options, representIssued }, result))
}

export const registrationHandlers = {
  'auth.signup': signUp,
} satisfies Partial<Record<ManagedEndpointName, ManagedHandler>>
