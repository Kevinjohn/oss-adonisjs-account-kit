import type { HttpContext } from '@adonisjs/core/http'
import {
  E_ACCOUNT_KIT_INVALID_INPUT,
  E_ACCOUNT_KIT_SOCIAL_TRANSACTION_INVALID,
  isCommittedFailure,
} from '../errors.ts'
import { isSocialProviderName } from '../social_providers.ts'
import { isSensitivePurpose, isSocialBeginIntent, isSocialIntent } from '../social_enums.ts'
import type {
  CurrentAccountInput,
  SensitivePurpose,
  SocialBeginInput,
  SocialIntent,
  SocialProviderName,
  SocialCallbackResult,
} from '../types.ts'
import type { ManagedGuard, ManagedHandler } from './managed_types.ts'
import type { ManagedEndpointName } from './routes.ts'
import {
  socialBeginValidator,
  socialCallbackValidator,
  socialConfirmationValidator,
  socialRegistrationValidator,
  socialTokenValidator,
} from './validators.ts'
import { rememberManagedMethod } from './last_used_method.ts'
import { describeFailure } from './response_helpers.ts'
import {
  forgetSessionState,
  rememberSessionState,
  requireSessionState,
  type SessionSocialState,
} from './social_session_state.ts'
import { generateVerifierAndChallenge } from './pkce_verifier.ts'
import {
  managedSocialAccountHandlers,
  type SocialHandler,
  type SocialRequest,
} from './managed_social_account_handlers.ts'

export { rememberManagedMethod } from './last_used_method.ts'

export type { ManagedSocialExtension } from './managed_types.ts'

function requireEnabledProviderName(
  value: string,
  enabled: readonly SocialProviderName[]
): SocialProviderName {
  if (!isSocialProviderName(value) || !enabled.includes(value))
    throw new E_ACCOUNT_KIT_INVALID_INPUT('Unsupported social provider')
  return value
}

function projectSocialCallbackResult(
  result: Exclude<SocialCallbackResult, { kind: 'handoff' }>
): Record<string, unknown> {
  switch (result.kind) {
    case 'reauthenticated':
      return { status: result.status, proof: result.proof }
    case 'registration_required':
      return { status: result.status, continuation: result.continuation }
    case 'verification_required':
      return { status: result.status, emailVerificationRequired: true }
    case 'linked':
    case 'link_required':
      return { status: result.status }
  }
}

/** Session guards get a server-held verifier; token guards must supply their own challenge. */
function resolveClientChallenge<Credential>(
  guard: ManagedGuard<Credential>,
  clientChallenge?: string
): { verifier: string | null; clientChallenge: string } {
  if (guard.strategy === 'session') {
    const { verifier, challenge } = generateVerifierAndChallenge()
    return { verifier, clientChallenge: challenge }
  }
  if (!clientChallenge) throw new E_ACCOUNT_KIT_INVALID_INPUT('Client challenge is required')
  return { verifier: null, clientChallenge }
}

/**
 * Session flows redeem the handoff in-request; token flows return the code for `auth.oauth.token`.
 *
 * @throws {AggregateError} If work and its transaction or credential cleanup both fail, or multiple cleanup steps fail.
 */
async function finishHandoff<Credential>({
  name,
  context,
  social,
  guard,
  extension,
  methodsEnabled,
  representIssued,
  result,
  saved,
}: SocialRequest<Credential> & {
  result: SocialCallbackResult
  saved: SessionSocialState | null
}): Promise<unknown> {
  const { response } = context
  if (result.kind === 'handoff') {
    if (saved) {
      const established = await social.redeemHandoff({
        code: result.handoffCode,
        verifier: saved.verifier,
        guard: guard.forRequest(context),
      })
      if (methodsEnabled) await rememberManagedMethod(context, name, saved.provider, extension)
      return response.ok({
        status: result.status,
        account: representIssued ? await representIssued(established.account) : established.account,
      })
    }
    return response.ok({ status: result.status, code: result.handoffCode })
  }
  return response.ok(projectSocialCallbackResult(result))
}

/**
 * Drop browser state only after the service consumed its row.
 *
 * @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed.
 */
async function finishSessionState(
  context: HttpContext,
  state: string | null,
  complete: () => Promise<SocialCallbackResult>
): Promise<SocialCallbackResult> {
  let consumed = false
  try {
    const result = await complete()
    consumed = true
    return result
  } catch (error) {
    consumed = isCommittedFailure(error)
    throw error
  } finally {
    if (state !== null && consumed) forgetSessionState(context, state)
  }
}

/** @throws {AggregateError} If work and its transaction or credential cleanup both fail, or multiple cleanup steps fail. */
const completeOAuthCallback: SocialHandler = async ({
  name,
  context,
  social,
  guard,
  extension,
  methodsEnabled,
  representIssued,
}) => {
  const { request, params } = context
  const provider = requireEnabledProviderName(params.provider, extension.providers)
  const isPost = name === 'auth.oauth.complete'
  const providerCode = request.input('code')
  if (request.input('error') || typeof providerCode !== 'string' || !providerCode)
    throw new E_ACCOUNT_KIT_SOCIAL_TRANSACTION_INVALID()
  const input = isPost
    ? await request.validateUsing(socialCallbackValidator)
    : {
        state: request.input('state') as string,
        intent: undefined,
      }
  if (typeof input.state !== 'string') throw new E_ACCOUNT_KIT_SOCIAL_TRANSACTION_INVALID()
  if (isPost && input.intent && !isSocialIntent(input.intent))
    throw new E_ACCOUNT_KIT_SOCIAL_TRANSACTION_INVALID()
  const saved =
    guard.strategy === 'session' ? requireSessionState(context, input.state, 'oauth_state') : null
  if (saved && saved.provider !== provider) throw new E_ACCOUNT_KIT_SOCIAL_TRANSACTION_INVALID()
  const intent = saved?.intent ?? (input.intent as SocialIntent | undefined) ?? 'login'
  const current: CurrentAccountInput | undefined =
    intent === 'login' || intent === 'confirm' ? undefined : await guard.current(context)
  const result = await finishSessionState(context, saved ? input.state : null, () =>
    social.callback({
      state: input.state,
      provider,
      intent,
      current,
      callback: context,
      admit: extension.admit,
    })
  )
  if (saved && result.kind === 'registration_required')
    rememberSessionState(context, result.continuation, {
      phase: 'continuation',
      verifier: saved.verifier,
      provider: saved.provider,
    })
  return finishHandoff({
    name,
    context,
    social,
    guard,
    extension,
    methodsEnabled,
    representIssued,
    result,
    saved,
  })
}

const socialHandlers = {
  ...managedSocialAccountHandlers,
  /** @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed. */
  'auth.oauth.redirect': async ({ context, social, guard, extension }) => {
    const { request, response, params } = context
    const provider = requireEnabledProviderName(params.provider, extension.providers)
    const input = await request.validateUsing(socialBeginValidator)
    if (!isSocialBeginIntent(input.intent ?? 'login'))
      throw new E_ACCOUNT_KIT_INVALID_INPUT('Invalid social intent')
    if (input.purpose && !isSensitivePurpose(input.purpose))
      throw new E_ACCOUNT_KIT_INVALID_INPUT('Invalid social proof purpose')
    const intent = (input.intent ?? 'login') as SocialBeginInput['intent']
    const current = intent === 'login' ? undefined : await guard.current(context)
    const { verifier, clientChallenge } = resolveClientChallenge(guard, input.clientChallenge)
    const beginInput = {
      provider,
      intent,
      current,
      purpose: input.purpose as SensitivePurpose | undefined,
      proof: input.proof,
      clientChallenge,
      context,
    }
    const result = await social.begin(beginInput)
    if (verifier)
      rememberSessionState(context, result.state, {
        phase: 'oauth_state',
        verifier,
        intent,
        provider,
      })
    return response.ok({ authorizationUrl: result.url })
  },
  /** @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed. */
  'auth.oauth.confirmation': async ({ context, social, guard, extension }) => {
    const { request, response, params } = context
    const provider = requireEnabledProviderName(params.provider, extension.providers)
    const input = await request.validateUsing(socialConfirmationValidator, {
      data: request.body(),
    })
    const { verifier, clientChallenge } = resolveClientChallenge(guard, input.clientChallenge)
    const confirmation = {
      provider,
      verificationToken: input.verificationToken,
      clientChallenge,
      context,
    }
    const result = await social.beginConfirmation(confirmation)
    if (verifier)
      rememberSessionState(context, result.state, {
        phase: 'oauth_state',
        verifier,
        intent: 'confirm',
        provider,
      })
    return response.ok({ authorizationUrl: result.url })
  },
  'auth.oauth.callback': completeOAuthCallback,
  'auth.oauth.complete': completeOAuthCallback,
  /** @throws {AggregateError} If work and its transaction or credential cleanup both fail, or multiple cleanup steps fail. */
  'auth.oauth.registration': async ({
    name,
    context,
    social,
    guard,
    extension,
    methodsEnabled,
    representIssued,
  }) => {
    const input = await context.request.validateUsing(socialRegistrationValidator, {
      data: context.request.body(),
    })
    const saved =
      guard.strategy === 'session'
        ? requireSessionState(context, input.continuation, 'continuation')
        : null
    const result = await finishSessionState(context, saved ? input.continuation : null, () =>
      social.completeRegistration({
        continuation: input.continuation,
        email: input.email,
        registrationData: input.registrationData,
        admit: extension.admit,
      })
    )
    return finishHandoff({
      name,
      context,
      social,
      guard,
      extension,
      methodsEnabled,
      representIssued,
      result,
      saved,
    })
  },
  /** @throws {AggregateError} If work and its transaction or credential cleanup both fail, or multiple cleanup steps fail. */
  'auth.oauth.token': async ({
    name,
    context,
    social,
    guard,
    extension,
    methodsEnabled,
    representIssued,
  }) => {
    const input = await context.request.validateUsing(socialTokenValidator, {
      data: context.request.body(),
    })
    const result = await social.redeemHandoff({
      code: input.code,
      verifier: input.verifier,
      guard: guard.forRequest(context),
    })
    if (
      methodsEnabled &&
      'provider' in result &&
      isSocialProviderName(result.provider) &&
      extension.providers.includes(result.provider)
    )
      await rememberManagedMethod(context, name, result.provider, extension)
    return context.response.ok({
      account: representIssued ? await representIssued(result.account) : result.account,
      token: guard.publicCredential!(result.credential),
    })
  },
} satisfies Partial<Record<ManagedEndpointName, SocialHandler>>

export type ManagedSocialEndpointName = keyof typeof socialHandlers

/**
 * Dispatch only after the managed router has applied guard, CSRF, throttle and no-store policy.
 *
 * @throws {AggregateError} If work and its transaction or credential cleanup both fail, or multiple cleanup steps fail.
 */
export async function executeManagedSocial<Credential>({
  name,
  methodsEnabled = true,
  ...request
}: Omit<SocialRequest<Credential>, 'name' | 'methodsEnabled'> & {
  name: ManagedSocialEndpointName
  methodsEnabled?: boolean
}): Promise<unknown> {
  try {
    return await socialHandlers[name]({ ...request, name, methodsEnabled })
  } catch (error) {
    // The client gets the generic 400; the provider's failure is logged by category only.
    if (error instanceof E_ACCOUNT_KIT_SOCIAL_TRANSACTION_INVALID && error.cause !== undefined)
      request.context.logger?.warn(
        { operation: name, outcome: 'provider_failed', failure: describeFailure(error.cause) },
        'Managed social provider failed'
      )
    throw error
  }
}

/** @throws {AggregateError} If work and its transaction or credential cleanup both fail, or multiple cleanup steps fail. */
const executeManagedSocialRoute: ManagedHandler = ({
  route,
  context,
  kit,
  options,
  methodsEnabled,
  representIssued,
}) =>
  executeManagedSocial({
    name: route.name as ManagedSocialEndpointName,
    context,
    social: kit.socialAuthentication,
    guard: options.guard,
    extension: options.extensions!.social!,
    methodsEnabled,
    representIssued,
  })

/** The managed router's entries for every social endpoint, keyed like `socialHandlers`. */
export const managedSocialHandlers = Object.fromEntries(
  Object.keys(socialHandlers).map((name) => [name, executeManagedSocialRoute])
) as Record<ManagedSocialEndpointName, ManagedHandler>
