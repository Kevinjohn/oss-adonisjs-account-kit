import type { HttpContext } from '@adonisjs/core/http'
import type { AccountKit } from '../account_kit.ts'
import type {
  AuthenticationGuard,
  CurrentAccount,
  CurrentAccountInput,
} from '../types_authentication.ts'
import type { ManagedMessage } from '../types_error_response.ts'
import type { Trx } from '../types_foundation.ts'
import type { SocialProviderName } from '../types_social.ts'
import type { ManagedOpenApiOptions } from './openapi_types.ts'
import type { ManagedCapability, ManagedEndpointName, ManagedRoute } from './route_types.ts'

/** Connects the managed routes to your existing guard. `createManagedGuard` builds one. */
export interface ManagedGuard<Credential> {
  /** Must match `authentication.strategy` in the config. */
  strategy: 'session' | 'access_tokens'
  /** Must match `authentication.guard` in the config. */
  name: string
  /**
   * Construct the existing selected guard's service adapter for this request.
   *
   * @example
   * ```ts
   * guard.forRequest(context)
   * ```
   */
  forRequest(context: HttpContext): AuthenticationGuard<Credential>
  /**
   * Authenticate through that guard and return its trusted `userId` and token id or session
   * revision. Account Kit scopes access-token lookups to `userId` and the configured
   * `authentication.tokenType`, so swapping `userId` and `tokenId` fails closed rather than
   * authenticating or keeping another account's token.
   *
   * @example
   * ```ts
   * await guard.current(context)
   * ```
   */
  current(context: HttpContext): Promise<CurrentAccountInput>
  /**
   * Return the current bearer credential for revocation. Required for access tokens with `authentication`.
   *
   * @example
   * ```ts
   * await tokenGuard.credentialForRevocation?.(context)
   * ```
   */
  credentialForRevocation?(context: HttpContext): Promise<Credential>
  /**
   * Expose only the opaque bearer value after successful token issuance.
   *
   * @example
   * ```ts
   * tokenGuard.publicCredential?.(credential)
   * ```
   */
  publicCredential?(credential: Credential): string
}

/**
 * Optional overrides for the managed routes: wording, social sign-in, replacement validators and
 * the account representation.
 *
 * @example
 * ```ts
 * const extensions: ManagedExtensions = {
 *   registration: { hideAccountExistence: true },
 * }
 * ```
 */
export interface ManagedExtensions {
  /** Public wording only; the stable status and machine code cannot be changed. */
  message?: ManagedMessage
  /** Social sign-in routes. Required when `socialAuthentication` is mounted. */
  social?: ManagedSocialExtension
  /** Overrides signup admission, request validation and the public response. */
  registration?: {
    /**
     * Answer eligible new and duplicate signups with the same 202 response without signing in.
     * Keep activation delivery for accounts that are created.
     *
     * @example
     * ```ts
     * registration: { hideAccountExistence: true }
     * ```
     */
    hideAccountExistence?: boolean
    /**
     * Application creation policy, required for managed signup in application mode. The email
     * is normalized from validated input. Resolve to admit, or throw to reject. Any writes made
     * through `trx` commit with the account and its activation proof.
     *
     * @example
     * ```ts
     * async admit({ email }, trx, context) {
     *   await admission.requireApproval(email, context, trx)
     * }
     * ```
     */
    admit?(input: { email: string }, trx: Trx, context: HttpContext): Promise<void>
    /**
     * Replaces the default HTTP schema. The registration service applies field mapping and domain
     * rules to the result.
     *
     * @example
     * ```ts
     * async validate({ request }) {
     *   return request.validateUsing(customSignupValidator)
     * }
     * ```
     */
    validate?(context: HttpContext): Promise<{
      email: string
      password?: string
      registrationData?: unknown
    }>
  }
  /** Replaces the invitation acceptance body validator. */
  invitationAcceptance?: {
    /**
     * HTTP schema for the acceptance body. Validate against `request.body()` so the bearer token
     * is never accepted from query parameters.
     */
    validate(context: HttpContext): Promise<{
      token: string
      password: string
      registrationData?: unknown
    }>
  }
  /** Replaces the profile update body validator. */
  profile?: {
    /** HTTP schema for the profile update body. */
    validate(context: HttpContext): Promise<{
      currentPassword?: string
      recentProof?: string
      email?: string
      registrationData?: unknown
    }>
  }
  /** After service reads; output is application-owned public data and must exclude secrets. */
  representAccount?(
    account: CurrentAccount,
    context: HttpContext
  ): Promise<Record<string, unknown>> | Record<string, unknown>
}

/** Options for `ManagedRoutes.register`. */
export interface ManagedRoutesOptions<Credential> {
  /** A static absolute prefix such as `/api`. */
  prefix: string
  /** Resolves the Account Kit service, normally `() => app.container.make(AccountKit)`. */
  kit(): Promise<AccountKit>
  /**
   * Your existing guard, adapted with `createManagedGuard`. Must match `authentication` in the
   * config.
   */
  guard: ManagedGuard<Credential>
  /** The route groups to mount. Each also needs its capability in the config. */
  enabled: readonly ManagedCapability[]
  /** Endpoint names to leave out, for example to replace one with your own route. */
  except?: readonly ManagedEndpointName[]
  /** Require verified email on active routes; defaults to true. Guard and revision checks always apply. */
  verificationRequired?: boolean
  /** Optional overrides; see `ManagedExtensions`. */
  extensions?: ManagedExtensions
  /** Schemas for application-owned bodies, used by `generateManagedOpenApi`. */
  openapi?: ManagedOpenApiOptions
}

/** Everything a managed handler may read once the shared request preamble has run. */
export interface ManagedRequest<Credential> {
  route: ManagedRoute
  context: HttpContext
  options: ManagedRoutesOptions<Credential>
  kit: AccountKit
  csrfToken: string | undefined
  /** The guard's trusted input for the signed-in caller; undefined on public routes. */
  accountInput: CurrentAccountInput | undefined
  account: CurrentAccount | undefined
  actorId: CurrentAccount['id'] | undefined
  methodsEnabled: boolean
  represent(value: CurrentAccount): Promise<Record<string, unknown>> | Record<string, unknown>
  representIssued(value: CurrentAccount): Promise<Record<string, unknown>>
}

export type ManagedHandler = <Credential>(request: ManagedRequest<Credential>) => Promise<unknown>

/**
 * Social sign-in options for `ManagedRoutes.register`, passed as `extensions.social`.
 *
 * Session clients support one in-flight social flow per browser session. The flow state lives in
 * the session, which is saved whole, so overlapping flows can drop each other's state; the losing
 * flow fails its callback and restarts.
 */
export interface ManagedSocialExtension {
  /** Public provider inventory, without client credentials or account data. */
  providers: readonly SocialProviderName[]
  /** Application creation policy; never inferred from a client body. */
  admit?: (
    profile: { provider: SocialProviderName; subject: string; email: string },
    trx: Trx
  ) => Promise<void>
  /** Optional trusted reader for a signed, visitor-local hint; never read account information. */
  lastUsedMethod?(context: HttpContext): Promise<'password' | SocialProviderName | null>
  /** Optional signed visitor-local writer called only after a credential is established. */
  rememberLastUsedMethod?(
    context: HttpContext,
    method: 'password' | SocialProviderName
  ): Promise<void>
}
