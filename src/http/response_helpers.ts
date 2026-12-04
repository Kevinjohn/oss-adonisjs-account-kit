/** Response shaping shared by managed endpoint handlers: proof errors, policy errors, account bodies. */
import type { HttpContext } from '@adonisjs/core/http'
import {
  E_ACCOUNT_KIT_DELIVERY,
  E_ACCOUNT_KIT_INVALID_TOKEN,
  isCommittedFailure,
} from '../errors.ts'
import type { CurrentAccount } from '../types.ts'
import {
  applyMappedHeaders,
  mapManagedErrorResponse,
  negotiateRequest,
  type ManagedMessage,
} from './responses.ts'
import type { AccountKitTranslator } from '../translator.ts'
import type { ManagedEndpointName } from './routes.ts'
import type { ManagedRequest } from './managed_types.ts'

/** The request's `@adonisjs/i18n` instance, set by its locale middleware, when the app has one. */
export function getRequestTranslator(context: HttpContext): AccountKitTranslator | undefined {
  return 'i18n' in context ? (context.i18n as AccountKitTranslator) : undefined
}

/** User-facing text looked up through the request's `@adonisjs/i18n` instance, with English as the fallback. */
export function translate(context: HttpContext, key: string, fallbackMessage: string): string {
  return getRequestTranslator(context)?.t(key, {}, fallbackMessage) ?? fallbackMessage
}

export function sendInvalidProofResponse(
  context: HttpContext,
  proof: 'password' | 'email' | 'invitation' | 'magicLink',
  message?: ManagedMessage
): unknown {
  const mapped = mapManagedErrorResponse(new E_ACCOUNT_KIT_INVALID_TOKEN(), {
    proof,
    request: context.request,
    message,
    i18n: getRequestTranslator(context),
  })!
  applyMappedHeaders(context, mapped)
  return context.response.status(mapped.status).send(mapped.body)
}

/**
 * A 422 for a rule the package checks itself, worded through the keys the `@adonisjs/i18n` VineJS
 * messages provider reads: `validator.shared.messages.<rule>`, with the field name from
 * `validator.shared.fields.<field>`.
 */
export function sendRuleViolationResponse(
  context: HttpContext,
  field: string,
  rule: string,
  fallbackMessage: string
): unknown {
  const i18n = getRequestTranslator(context)
  const message = i18n
    ? i18n.t(
        `validator.shared.messages.${rule}`,
        { field: i18n.t(`validator.shared.fields.${field}`, {}, field) },
        fallbackMessage
      )
    : fallbackMessage
  // Same media type, caching and shape as the VineJS 422s the managed routes send.
  const contentType = negotiateRequest(context.request)
  context.response.header('Cache-Control', 'no-store')
  context.response.vary('Accept')
  context.response.header('Content-Type', contentType)
  return context.response
    .status(422)
    .send(
      contentType === 'application/json'
        ? { errors: [{ field, rule, message }] }
        : { errors: [{ code: rule, title: message, source: { pointer: field } }] }
    )
}

export function sendPasswordRulesErrorResponse(
  context: HttpContext,
  field: 'password' | 'newPassword'
): unknown {
  return sendRuleViolationResponse(
    context,
    field,
    'passwordPolicy',
    'Password does not meet the policy.'
  )
}

export function buildPublicAccountBody(account: CurrentAccount): Record<string, unknown> {
  return {
    id: account.id,
    email: account.email,
    unverifiedEmail: account.unverifiedEmail,
    hasPassword: account.hasPassword,
    active: account.active,
  }
}

/** The body after a sign-in: the issued account, plus the bearer token under `access_tokens`. */
export async function renderIssuedAccountBody<Credential>(
  { options, representIssued }: Pick<ManagedRequest<Credential>, 'options' | 'representIssued'>,
  result: { account: CurrentAccount; credential: Credential }
): Promise<Record<string, unknown>> {
  return {
    account: await representIssued(result.account),
    ...(options.guard.strategy === 'access_tokens'
      ? { token: options.guard.publicCredential!(result.credential) }
      : {}),
  }
}

/** Untrusted display text for the sign-in list: the client's User-Agent. The service truncates it. */
export function signInLabel(context: HttpContext): string | undefined {
  return context.request.header('user-agent') || undefined
}

/**
 * A loggable category for a caught error: its string `code` when it has one, else its class name.
 * Never the message, stack or cause, which can carry submitted values.
 */
export function describeFailure(error: unknown): string {
  if (error && typeof error === 'object') {
    const code = (error as { code?: unknown }).code
    if (typeof code === 'string' && /^[\w.:-]{1,100}$/.test(code)) return code
    const name = (error as { constructor?: { name?: unknown } }).constructor?.name
    if (typeof name === 'string' && /^[\w$]{1,100}$/.test(name)) return name
  }
  return typeof error
}

/**
 * Logs a managed recovery diagnostic: the endpoint name, the outcome and, when given, a
 * `failure` category from `describeFailure`. Nothing the client submitted is logged.
 */
export function logRecoveryDiagnostic(
  context: HttpContext,
  operation: ManagedEndpointName,
  outcome:
    | 'delivery_failed'
    | 'followup_failed'
    | 'authentication_failed'
    | 'representation_failed'
    | 'session_end_failed'
    | 'session_refresh_failed'
    | 'hint_write_failed',
  failure?: unknown
): void {
  context.logger?.warn(
    { operation, outcome, ...(failure === undefined ? {} : { failure: describeFailure(failure) }) },
    'Managed account operation needs reconciliation'
  )
}

/**
 * Logs a failure that happened after the operation committed, with the `failure` category of the
 * follow-up that failed, and returns `true`; returns `false` for any other error, which the caller
 * rethrows or maps.
 */
export function reportCommittedFailure(
  context: HttpContext,
  operation: ManagedEndpointName,
  error: unknown
): boolean {
  if (!isCommittedFailure(error)) return false
  const cause = error.cause
  logRecoveryDiagnostic(
    context,
    operation,
    error instanceof E_ACCOUNT_KIT_DELIVERY ? 'delivery_failed' : 'followup_failed',
    cause === undefined ? error : Array.isArray(cause) ? new AggregateError(cause) : cause
  )
  return true
}
