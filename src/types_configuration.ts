import type { Secret } from '@adonisjs/core/helpers'
import type {
  Trx,
  AccountUser,
  UsersAdapter,
  Invitation,
  Capability,
  CredentialChangeContext,
  SessionsRevokedContext,
  LifecycleNotification,
  AuthorizationCallbacks,
  UrlCallbacks,
  NotificationCallbacks,
  ThrottleBudget,
  InvitationThrottle,
  SocialAuthenticationConfig,
  AuthenticationConfig,
  ResolvedAuthenticationConfig,
} from './types.ts'

/** The configuration passed to `defineConfig` in `config/account_kit.ts`. */
export interface AccountKitConfig {
  /**
   * Reads and writes your users. Use `createLucidAdapter` for a Lucid model. Required here or
   * through `AccountKitCallbackConfiguration`.
   */
  users?: UsersAdapter
  /**
   * The capabilities to turn on. Defaults to `passwordReset`, `emailVerification` and
   * `emailPasswordManagement`.
   */
  enabled?: Capability[]
  /** Your invitation rules. Without them every invitation action is denied. */
  authorize?: Partial<AuthorizationCallbacks>
  /** Builds the links in account emails. Each enabled flow needs its builder. */
  urls: Partial<UrlCallbacks>
  /** Sends account emails. Each enabled flow needs its callbacks. */
  notify: Partial<NotificationCallbacks>
  /**
   * The delivery guarantee the application provides; durable requires an application queue or
   * outbox. Account Kit validates and exposes it, and setup writes it; the application passes it to
   * `notificationReadiness`. Account Kit sends messages the same way either way.
   */
  delivery?: 'best-effort' | 'durable' | 'capture'
  /**
   * Runs inside the acceptance transaction, for example to assign the invitation's role. Use `trx`
   * for every write; throwing rolls back the new account.
   */
  onInvitationAccepted?: (user: AccountUser, invitation: Invitation, trx: Trx) => Promise<void>
  /**
   * Runs after commit when credentials change. Prefer `onCredentialsChangedTransaction`; the two
   * are mutually exclusive.
   */
  onCredentialsChanged?: (user: AccountUser, context: CredentialChangeContext) => Promise<void>
  /**
   * Runs inside the transaction that issues a reset link, after the old link is replaced. Throwing
   * keeps the previous link. Keep it database-only: SQLite may retry it.
   */
  onPasswordResetIssuedTransaction?: (user: AccountUser, trx: Trx) => Promise<void>
  /**
   * Optional. Revokes your own sessions or tokens in the same transaction as a password or email
   * change. Without `authentication`, Account Kit revokes none, so this hook is then the only
   * revocation.
   */
  onCredentialsChangedTransaction?: (
    user: AccountUser,
    context: CredentialChangeContext,
    trx: Trx
  ) => Promise<void>
  /**
   * Runs inside the transaction of `authentication.sessions.revoke` and `revokeOthers`, after the
   * rows are deleted. Use `trx` for every write; throwing keeps the sign-ins. For rows bound to a
   * sign-in prefer a foreign key with `ON DELETE CASCADE`, which also covers logout, pruning,
   * credential changes and account deletion; this hook is for audit or outbox rows. Keep it
   * database-only: SQLite may retry it.
   */
  onSessionsRevokedTransaction?: (
    user: AccountUser,
    context: SessionsRevokedContext,
    trx: Trx
  ) => Promise<void>
  /** Receives account events after commit, for audit logs. */
  onLifecycleNotification?: (event: LifecycleNotification) => Promise<void>
  /**
   * The users table for a custom adapter without `resolveMetadata`. Default `users`. The Lucid
   * adapter derives it.
   */
  usersTable?: string
  /** The name of the unique email constraint, for a custom adapter. */
  emailConstraint?: string
  /**
   * A stable secret of at least 32 bytes, normally `env.get('APP_KEY')`. Limiter keys are HMACs of
   * it, so the store never holds an email or IP.
   */
  limiterSecret: Secret<string> | string
  /** Separates limiter keys for apps sharing a store. Default `default`. */
  limiterNamespace?: string
  /**
   * How long each kind of link stays valid, as a duration string or seconds. Defaults: reset,
   * verification and email change 1h, invitation 7d, magic link 15m.
   */
  expiresIn?: {
    passwordReset?: string | number
    emailVerification?: string | number
    invitation?: string | number
    emailChange?: string | number
    magicLink?: string | number
  }
  /** The general per-identity rate limit. Default 5 requests per 15 minutes. */
  throttle?: Partial<ThrottleBudget>
  /** Invitation rate limits, overriding the defaults one at a time. */
  invitationThrottle?: Partial<InvitationThrottle>
  /**
   * The minimum time a reset or magic-link request takes, so the response time does not reveal
   * whether the address exists. Default 300; keep it above the password hash cost.
   */
  minRequestMs?: number
  /** Random bytes in each proof token. Default 40, from 16 to 64. */
  tokenSecretLength?: number
  /**
   * Signs people in through your existing Auth guard. Needed for login, magic links and signed-in
   * devices.
   */
  authentication?: AuthenticationConfig
  /** Who may sign up. Required even when `registration` is not enabled. */
  registration: {
    availability: 'open' | 'closed' | 'application'
    /** Map the raw registration input to the extra fields stored with the user. */
    mapFields?: (input: unknown) => Promise<Record<string, unknown>> | Record<string, unknown>
  }
  /** Rules for new passwords, overriding the defaults one at a time. */
  passwordPolicy?: Partial<PasswordRules>
  /** Google and GitHub providers, for `socialAuthentication`. */
  socialAuthentication?: SocialAuthenticationConfig
  /** Options for `sessionManagement`. */
  sessionManagement?: SessionManagementConfig
  /**
   * Application data for the account export. Runs inside the export transaction; return a
   * JSON-serializable value. Its result becomes the export's `application` section.
   */
  exportAccountData?: (user: AccountUser, trx: Trx) => Promise<unknown>
  /**
   * Delete or anonymise application rows before the user row is deleted. Use only trx and no
   * remote side effects: it may run again when SQLite retries a busy transaction. Throwing
   * aborts the deletion.
   */
  onAccountDeletingTransaction?: (user: AccountUser, trx: Trx) => Promise<void>
  /** Options for `accountDeletion`. */
  accountDeletion?: AccountDeletionConfig
  /** Options for `emailVerification`. */
  emailVerification?: EmailVerificationConfig
}

/** How `emailVerification.complete` activates an account. */
export type EmailVerificationCompletionMode = 'set-password' | 'confirm-only'

/** Options for `emailVerification`. */
export interface EmailVerificationConfig {
  /**
   * `'set-password'` (default): activation requires a password, overwrites any earlier
   * password, and revokes prior sessions/tokens.
   * `'confirm-only'`: activation confirms the address without changing the password or
   * revoking active sessions.
   */
  completionMode?: EmailVerificationCompletionMode
}

/** Options for `accountDeletion`. */
export interface AccountDeletionConfig {
  /** Invitations the user sent: `revoke` (default) deletes them, `keep` leaves them acceptable. */
  invitations?: 'keep' | 'revoke'
}

/**
 * Expiry rules for tracked browser sessions.
 *
 * @example
 * ```ts
 * import type { SessionManagementConfig } from '@kevinjohn/adonisjs-account-kit/types'
 *
 * const sessionManagement: SessionManagementConfig = { idleExpiry: '30d', absoluteExpiry: '90d' }
 * ```
 */
export interface SessionManagementConfig {
  /** A sign-in unused for this long is signed out. Default `30d`; must exceed five minutes. */
  idleExpiry?: string | number
  /** Maximum age from sign-in, even while active. Omit to use only the idle deadline. */
  absoluteExpiry?: string | number
}

/**
 * Rules for new passwords. Applies to registration, reset, invitation acceptance, activation and
 * password change. Lengths count Unicode code points. Login still verifies existing passwords.
 *
 * @example
 * ```ts
 * import type { PasswordRules } from '@kevinjohn/adonisjs-account-kit/types'
 *
 * const passwordPolicy: Partial<PasswordRules> = {
 *   minLength: 15,
 *   maxLength: 128,
 *   rejectCommon: true,
 *   rejectAccountEmail: true,
 * }
 * ```
 */
export interface PasswordRules {
  /** Minimum length, at least 8. Default 8. */
  minLength: number
  /** Maximum length, or null for the service ceiling of 256. Default null. */
  maxLength: number | null
  /** Require a letter. Default false. */
  letters: boolean
  /** Require upper and lower case. Default false. */
  mixedCase: boolean
  /** Require a digit. Default false. */
  numbers: boolean
  /** Require a symbol. Default false. */
  symbols: boolean
  /**
   * Minimum strength score, 0 to 4, from the estimated entropy of the password's length and
   * character mix (under 28 bits scores 0; 110 or more scores 4). Default 0.
   */
  minScore: 0 | 1 | 2 | 3 | 4
  /** Reject a whole-password match against the bundled list. Enabled by setup. Default false. */
  rejectCommon?: boolean
  /**
   * Reject a password containing the account's email address or its local part.
   * Enabled by setup. Default false.
   */
  rejectAccountEmail?: boolean
  /** Additional terms to reject inside new passwords. Terms shorter than four characters are ignored. */
  contextWords?: readonly string[]
  /** Enable Have I Been Pwned screening, or leave unset for no network requests. */
  breached?: BreachedPasswordPolicy
}

/**
 * Opt-in Have I Been Pwned screening for new passwords.
 *
 * @example
 * ```ts
 * import type { BreachedPasswordPolicy } from '@kevinjohn/adonisjs-account-kit/types'
 *
 * const breached: BreachedPasswordPolicy = { failureMode: 'closed', timeoutMs: 1000 }
 * ```
 */
export interface BreachedPasswordPolicy {
  /** Continue on service failure ('open') or refuse the password operation ('closed'). */
  failureMode: 'open' | 'closed'
  /** Deadline including the response body, 1 to 3000 milliseconds. Default 1000. */
  timeoutMs?: number
}

/**
 * `AccountKitConfig` after validation and default resolution.
 *
 * @example
 * ```ts
 * import type { ResolvedConfig } from '@kevinjohn/adonisjs-account-kit/types'
 *
 * function getSessionLifetime(config: ResolvedConfig) {
 *   return config.sessionManagement.absoluteExpiry
 * }
 * ```
 */
export interface ResolvedConfig extends Omit<
  AccountKitConfig,
  | 'users'
  | 'enabled'
  | 'authorize'
  | 'urls'
  | 'notify'
  | 'delivery'
  | 'onInvitationAccepted'
  | 'usersTable'
  | 'limiterSecret'
  | 'limiterNamespace'
  | 'expiresIn'
  | 'throttle'
  | 'invitationThrottle'
  | 'minRequestMs'
  | 'authentication'
  | 'passwordPolicy'
  | 'sessionManagement'
  | 'accountDeletion'
  | 'emailVerification'
> {
  users: UsersAdapter
  enabled: Capability[]
  authorize: AuthorizationCallbacks
  urls: UrlCallbacks
  notify: NotificationCallbacks
  delivery: 'best-effort' | 'durable' | 'capture'
  /**
   * `AccountKitConfig.onInvitationAccepted`. Without one, calling it throws
   * `E_ACCOUNT_KIT_CAPABILITY_DISABLED`; invitations require the hook, so the package never calls that.
   */
  onInvitationAccepted: NonNullable<AccountKitConfig['onInvitationAccepted']>
  usersTable: string
  limiterSecret: string
  limiterNamespace: string
  expiresIn: Required<NonNullable<AccountKitConfig['expiresIn']>>
  throttle: ThrottleBudget
  invitationThrottle: InvitationThrottle
  minRequestMs: number
  tokenSecretLength: number
  authentication?: ResolvedAuthenticationConfig
  passwordPolicy: PasswordRules
  sessionManagement: SessionManagementConfig & { idleExpiry: string | number }
  accountDeletion: Required<AccountDeletionConfig>
  emailVerification: Required<EmailVerificationConfig>
}

/**
 * Callbacks an application provider registers through `AccountKitCallbackConfiguration` instead of
 * passing them to `defineConfig`. Each field may come from one place only.
 */
export interface AccountKitCallbacks {
  /** `AccountKitConfig.users`. */
  users?: AccountKitConfig['users']
  /** `AccountKitConfig.authorize`. */
  authorize?: AccountKitConfig['authorize']
  /** `AccountKitConfig.registration.mapFields`. */
  mapRegistrationFields?: NonNullable<AccountKitConfig['registration']['mapFields']>
  /** `AccountKitConfig.onInvitationAccepted`. */
  onInvitationAccepted?: AccountKitConfig['onInvitationAccepted']
  /** `AccountKitConfig.onCredentialsChangedTransaction`. */
  onCredentialsChangedTransaction?: AccountKitConfig['onCredentialsChangedTransaction']
  /** `AccountKitConfig.onAccountDeletingTransaction`. */
  onAccountDeletingTransaction?: AccountKitConfig['onAccountDeletingTransaction']
}
