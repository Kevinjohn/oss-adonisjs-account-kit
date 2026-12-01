import type { HttpContext } from '@adonisjs/core/http'
import type { CurrentAccount, CurrentAccountInput } from '../types.ts'
import { E_ACCOUNT_KIT_INVALID_SESSION, E_ACCOUNT_KIT_UNVERIFIED_EMAIL } from '../errors.ts'
import { hasManagedSession, resolveManagedCurrent } from './managed_session_guard.ts'
import { applyProofHeaders } from './proof_headers.ts'
import { logRecoveryDiagnostic, buildPublicAccountBody } from './response_helpers.ts'
import type { ManagedHandler, ManagedRoutesOptions } from './managed_types.ts'
import type { ManagedEndpointName, ManagedRoute } from './routes.ts'
import { InvalidArgumentsException } from '@adonisjs/core/exceptions'

function applyRouteResponseHeaders(context: HttpContext, route: ManagedRoute): void {
  if (!route.proof) return
  applyProofHeaders(context.response)
}

interface ManagedRequestExecution<Credential> {
  route: ManagedRoute
  context: HttpContext
  options: ManagedRoutesOptions<Credential>
  methodsEnabled: boolean
  handlers: Record<ManagedEndpointName, ManagedHandler>
}

/**
 * Run the shared managed request checks before dispatching exactly one registered handler.
 *
 * @throws {AggregateError} If work and its transaction or credential cleanup both fail, or multiple cleanup steps fail.
 */
export async function executeManagedRequest<Credential>({
  route,
  context,
  options,
  methodsEnabled,
  handlers,
}: ManagedRequestExecution<Credential>): Promise<unknown> {
  applyRouteResponseHeaders(context, route)
  const { request } = context
  const csrfToken = (request as typeof request & { csrfToken?: string }).csrfToken
  if (
    options.guard.strategy === 'session' &&
    (route.method !== 'GET' || route.name === 'auth.csrf') &&
    typeof csrfToken !== 'string'
  )
    throw new InvalidArgumentsException('Managed session routes require Shield CSRF middleware')
  const kit = await options.kit()
  kit.managedHttp.assertGuard(options.guard)
  if (route.proof) await kit.managedHttp.consume({ endpoint: route.name, clientKey: request.ip() })
  let accountInput: CurrentAccountInput | undefined
  let account: CurrentAccount | undefined
  try {
    if (route.access !== 'public') {
      const current = await resolveManagedCurrent(options.guard, context, kit)
      accountInput = current.input
      const requireActive = route.access === 'active' && options.verificationRequired !== false
      if (current.account) {
        if (requireActive && !current.account.active) throw new E_ACCOUNT_KIT_UNVERIFIED_EMAIL()
        account = current.account
      } else {
        account = requireActive
          ? await kit.authentication.requireActive(accountInput)
          : await kit.authentication.current(accountInput)
      }
    }
  } catch (error) {
    // A stale session can still log out: end it here instead of refusing the logout.
    if (
      route.name !== 'account.credential.revoke' ||
      options.guard.strategy !== 'session' ||
      !(error instanceof E_ACCOUNT_KIT_INVALID_SESSION) ||
      (!accountInput && !hasManagedSession(context, options.guard.name))
    )
      throw error
    await options.guard.forRequest(context).terminate()
    return context.response.noContent()
  }
  const actorId = account?.id
  const represent = (value: CurrentAccount) =>
    options.extensions?.representAccount?.(value, context) ?? buildPublicAccountBody(value)
  const representIssued = async (value: CurrentAccount) => {
    try {
      return await represent(value)
    } catch {
      logRecoveryDiagnostic(context, route.name, 'representation_failed')
      return buildPublicAccountBody(value)
    }
  }
  return handlers[route.name]({
    route,
    context,
    options,
    kit,
    csrfToken,
    accountInput,
    account,
    actorId,
    methodsEnabled,
    represent,
    representIssued,
  })
}
