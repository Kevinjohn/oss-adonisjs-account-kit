import type { Trx, TokenId, UserId, AccountUser, ThrottleBudget } from './types.ts'

/**
 * Signs people in through an existing AdonisJS Auth guard.
 *
 * @example
 * ```ts
 * const authentication: AuthenticationConfig = {
 *   strategy: 'access_tokens',
 *   guard: 'api',
 *   tokenAbilities: ['profile:read'],
 *   tokenExpiresIn: '30m',
 * }
 * ```
 */
export interface AuthenticationConfig {
  /** The guard type: `session` or `access_tokens`. */
  strategy: 'session' | 'access_tokens'
  /** The name of the existing guard in `config/auth.ts`. */
  guard: string
  /** Return false to deny login and protected access. Called under the account lock. */
  canAccess?: (user: AccountUser, trx: Trx) => Promise<boolean>
  /** Failed logins allowed per client. Default 10 per minute. */
  clientLimit?: ThrottleBudget
  /**
   * Failed logins allowed per client and email. Default 5 per minute, then blocked for 20 minutes.
   */
  identityLimit?: ThrottleBudget & { blockDuration?: string }
  /** Abilities on issued access tokens. Defaults to an empty list. Use `['*']` for wildcard access. */
  tokenAbilities?: string[]
  /** Defaults to one hour. Use `'provider'` to delegate expiry to the host token provider. */
  tokenExpiresIn?: string | number
  /**
   * The access-token table. Default `auth_access_tokens`. Its `id` must be a positive safe integer,
   * since sign-in ids are published as numbers; listing or revoking sign-ins throws
   * `E_ACCOUNT_KIT_INVALID_CONFIGURATION` for a UUID or larger key.
   */
  tokenTable?: string
  /** The native token provider's storage type. Default `auth_token`. */
  tokenType?: string
}

/** `AuthenticationConfig` with every default filled in. */
export interface ResolvedAuthenticationConfig extends Omit<
  AuthenticationConfig,
  | 'clientLimit'
  | 'identityLimit'
  | 'tokenAbilities'
  | 'tokenExpiresIn'
  | 'tokenTable'
  | 'tokenType'
  | 'canAccess'
> {
  clientLimit: ThrottleBudget
  identityLimit: ThrottleBudget & { blockDuration: string }
  tokenAbilities: string[]
  tokenExpiresIn: string | number | null
  tokenTable: string
  tokenType: string
  /** `AuthenticationConfig.canAccess`, or a callback that always allows. */
  canAccess: (user: AccountUser, trx: Trx) => Promise<boolean>
}

/** Input for `authentication.login`. */
export interface PasswordLoginInput {
  /** The address the user typed. */
  email: string
  /** The password the user typed. */
  password: string
  /** Stable, trusted client identity derived after proxy configuration. */
  clientKey: string
  /** Untrusted display text for the sign-in list, such as a User-Agent; at most 255 characters. */
  sessionLabel?: string
}

/** Safe account data for the signed-in user. The active state describes account lifecycle. */
export interface CurrentAccount {
  id: UserId
  email: string
  /** An address waiting for confirmation, or null. */
  unverifiedEmail: string | null
  /** False when the account has no local password (social-only, or email-first before it sets one). */
  hasPassword: boolean
  /** False for an unclaimed account. True can include an unconfirmed address. */
  active: boolean
}

/** The authenticated account and its locked transaction, valid only during `withCurrent`. */
export interface CurrentAccountContext {
  /** The account accepted at the start of the callback. */
  account: CurrentAccount
  /** The caller's registry row ID when session management is enabled. */
  signInId?: number
  /** The Kit-owned transaction for this callback. */
  trx: Trx
  /**
   * Read the live credential revision in this transaction, including this callback's writes.
   *
   * @example
   * ```ts
   * await kit.authentication.withCurrent(current, async (accountContext) => {
   *   return accountContext.readCredentialRevision()
   * })
   * ```
   */
  readCredentialRevision(): Promise<string | null>
}

/**
 * Input for caller-authorized inspection. Adapters and access callbacks must be read-only through
 * the supplied transaction and safe to retry; unavailable accounts share `E_ACCOUNT_KIT_ACCOUNT_ACCESS_DENIED`.
 */
export interface AccountAccessInput {
  /** The account to inspect. No credential for it is needed or accepted. */
  userId: UserId
  /** When true, an unclaimed account is denied. */
  requireActive: boolean
}

/**
 * One point-in-time read of account eligibility and credential revision, not lasting authorization.
 * A `E_ACCOUNT_KIT_POST_COMMIT` discards this result; retry is safe under the inspection dependency contract.
 */
export interface AccountAccessSnapshot {
  account: CurrentAccount
  /** The canonical UTC revision, or null before the first credential change. */
  revision: string | null
}

/** Identifies the signed-in credential so Account Kit can check it is still valid. */
export interface CurrentAccountInput {
  /** The id your guard authenticated. */
  userId: UserId
  /** Mandatory for session guards, even when the current database stamp is null. */
  revision?: string | null
  /** Trusted identifier from the authenticated access-token guard. Mandatory for token guards. */
  tokenId?: TokenId
  /**
   * Session sign-in handle the guard stored at login. Mandatory for session guards with
   * `sessionManagement`; when present it is checked against its sign-in record even with the
   * capability off.
   */
  sessionHandle?: string
}

/** One place the user is signed in: a session registry row or an access token. */
export interface SignIn {
  /** Pass it to `sessions.revoke`. */
  id: number
  /** Display text recorded at login, such as a User-Agent. Untrusted. */
  label: string | null
  /** When the user signed in, as an ISO 8601 string. */
  createdAt: string
  /** When the sign-in was last used, or null. */
  lastSeenAt: string | null
  /** When it expires, or null for a token without expiry. */
  expiresAt: string | null
  /** True for the sign-in making this request. */
  current: boolean
}

/** Describes a revocation of specific sign-ins by their owner. */
export interface SessionsRevokedContext {
  /** Whose sign-ins were revoked. */
  userId: UserId
  /** A unique id for this revocation, shared with the `sessions.revoked` event. */
  operationId: string
  /**
   * Ids of the rows this call deleted, as `authentication.sessions.list` reports them: session
   * rows under the session strategy, token rows under access tokens. Length equals the event's
   * `count`.
   */
  signInIds: readonly number[]
}

/**
 * Adapts your AdonisJS guard so Account Kit can create and end real sessions or tokens.
 * `createManagedGuard` builds one.
 */
export type AuthenticationGuard<Credential> =
  | {
      strategy: 'session'
      /** The guard's name in `config/auth.ts`. */
      name: string
      /** `handle` is set when `sessionManagement` is enabled; store it in the session. */
      establish(userId: UserId, revision: string | null, handle?: string): Promise<Credential>
      /**
       * End the current session.
       *
       * @example
       * ```ts
       * await sessionGuard.terminate()
       * ```
       */
      terminate(credential?: Credential): Promise<void>
      /**
       * Store a new revision for the current session, where `establish` stored the first one.
       *
       * @example
       * ```ts
       * await sessionGuard.refresh?.(revision)
       * ```
       */
      refresh?(revision: string | null): Promise<void>
      /**
       * The handle this session holds before `establish` replaces it. Its sign-in row is removed,
       * so signing in again in the same browser leaves no orphaned device in the list.
       *
       * @example
       * ```ts
       * const handle = sessionGuard.previousHandle?.()
       * ```
       */
      previousHandle?(): string | undefined
    }
  | {
      strategy: 'access_tokens'
      /** The guard's name in `config/auth.ts`. */
      name: string
      /** Issue a token for the user; the credential carries the token value once. */
      establish(
        userId: UserId,
        abilities: string[],
        expiresIn: string | number | null,
        options?: { name?: string }
      ): Promise<Credential>
      /**
       * Revoke the given token, or the one that authenticated the request.
       *
       * @example
       * ```ts
       * await tokenGuard.forRequest(context).terminate(await tokenGuard.credentialForRevocation(context))
       * ```
       */
      terminate(credential?: Credential): Promise<void>
    }
