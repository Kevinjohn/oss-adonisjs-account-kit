import {
  pruneExpired,
  pruneExpiredWithScanStatus,
  type PruneCounts,
  type PruneInput,
  type PruneResult,
} from './maintenance.ts'
import { E_ACCOUNT_KIT_CAPABILITY_DISABLED, E_ACCOUNT_KIT_INVALID_CONFIGURATION } from './errors.ts'
import type { Database } from '@adonisjs/lucid/database'
import type { LimiterService } from '@adonisjs/limiter/types'
import {
  inspectPasswordReset,
  requestPasswordReset,
  completePasswordReset,
} from './password_reset.ts'
import { createAuthentication } from './authentication.ts'
import { completeMagicLink, inspectMagicLink, requestMagicLink } from './magic_link.ts'
import { createSignInManagement } from './session_management.ts'
import { register } from './registration.ts'
import { completeVerification, inspectVerification, sendVerification } from './verification.ts'
import {
  changePassword,
  completeEmailChange,
  inspectEmailChange,
  requestEmailChange,
  updateProfile,
} from './credentials.ts'
import { createThrottler } from './throttle.ts'
import { createManagedHttp } from './managed_http.ts'
import { createSocialIdentity } from './social_identity.ts'
import { issueOperatorInvitation, issueOperatorResetLink } from './operator.ts'
import { assertSQLiteWriterLock } from './transaction.ts'
import { lockUser } from './user_lock.ts'
import { exportAccountData } from './account_export.ts'
import type { ServiceDependencies } from './service_dependencies.ts'
import { deleteAccount } from './account_deletion.ts'
import {
  acceptInvitation,
  inspectInvitation,
  paginateInvitations,
  resendInvitation,
  revokeInvitation,
  sendInvitation,
} from './invitations.ts'
import type {
  AccountDataInput,
  AccountExport,
  AccountUser,
  AuthenticationGuard,
  ChangePasswordInput,
  CurrentAccount,
  MagicLinkCompleteInput,
  MagicLinkInspectInput,
  MagicLinkRequestInput,
  CompleteEmailChangeInput,
  InspectEmailChangeInput,
  RequestEmailChangeInput,
  UpdateProfileInput,
  UpdateProfileResult,
  Invitation,
  InvitationPage,
  Capability,
  InvitationsAcceptInput,
  InvitationsInspectInput,
  InvitationsListInput,
  InvitationsResendInput,
  InvitationsRevokeInput,
  InvitationsSendInput,
  InvitationIssuer,
  ManualInvitationDelivery,
  OperatorInviteInput,
  OperatorInviteResult,
  OperatorResetLinkInput,
  OperatorResetLinkResult,
  PasswordResetInspectInput,
  PasswordResetRequestInput,
  PasswordResetCompleteInput,
  ResolvedConfig,
  RegistrationAdmission,
  RegistrationInput,
  VerificationCompleteInput,
  VerificationInspectInput,
  VerificationSendInput,
  Trx,
  UserId,
} from './types.ts'

export { defineConfig } from './config.ts'

/**
 * The account service. Resolve it from the container with `app.container.make(AccountKit)`. Each
 * capability group throws `E_ACCOUNT_KIT_CAPABILITY_DISABLED` when its capability is not in `enabled`.
 * The `authentication` group depends on the `authentication` config block, except `sessions`, which
 * needs `sessionManagement`, and `retirementImpact`, which returns an empty inventory without
 * scanning accounts when no login methods are configured. `maintenance` is always available.
 *
 * @example
 * ```ts
 * import { AccountKit } from '@kevinjohn/adonisjs-account-kit'
 * import app from '@adonisjs/core/services/app'
 *
 * const kit = await app.container.make(AccountKit)
 * await kit.maintenance.prune({ batchSize: 100 })
 * ```
 */
export class AccountKit {
  readonly #deps: ServiceDependencies

  constructor(deps: { config: ResolvedConfig; db: Database; limiter: LimiterService }) {
    this.#deps = {
      config: deps.config,
      db: deps.db,
      limiter: deps.limiter,
      throttler: createThrottler({
        limiter: deps.limiter,
        secret: deps.config.limiterSecret,
        namespace: deps.config.limiterNamespace,
      }),
    }
  }

  /** @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed. */
  #runEnabledCapability<T>(capability: Capability, run: () => Promise<T>): Promise<T> {
    if (!this.#deps.config.enabled.includes(capability))
      return Promise.reject(new E_ACCOUNT_KIT_CAPABILITY_DISABLED(`${capability} is disabled`))
    return run()
  }

  /** Adapter lookups and account locking for trusted server-side extensions. */
  readonly users = {
    /**
     * Find an account by id. Pass the caller's transaction to read its uncommitted state.
     * Rejects when the adapter does not implement `findById`.
     *
     * @example
     * ```ts
     * const user = await kit.users.findById(userId, trx)
     * ```
     */
    findById: async (id: UserId, trx?: Trx): Promise<AccountUser | null> => {
      const { users } = this.#deps.config
      if (typeof users.findById !== 'function')
        throw new E_ACCOUNT_KIT_INVALID_CONFIGURATION(
          'users.findById',
          'account_kit: users.findById must be a function'
        )
      return users.findById(id, trx)
    },
    /**
     * Find several accounts by id, keyed by the ids passed in. Unknown and hidden ids are absent
     * from the map. Pass the caller's transaction to read its uncommitted state. An adapter
     * without `findByIds` answers through `findById`, one query per distinct id.
     *
     * @example
     * ```ts
     * const users = await kit.users.findByIds([ownerId, memberId], trx)
     * const owner = users.get(ownerId)
     * ```
     */
    findByIds: async (ids: readonly UserId[], trx?: Trx): Promise<Map<UserId, AccountUser>> => {
      const { users } = this.#deps.config
      if (users.findByIds) return users.findByIds(ids, trx)
      const found = new Map<UserId, AccountUser>()
      for (const id of new Set(ids)) {
        const user = await this.users.findById(id, trx)
        if (user) found.set(id, user)
      }
      return found
    },
    /**
     * Find an account by its normalised email address.
     * Rejects when the adapter does not implement `findByEmail`.
     *
     * @example
     * ```ts
     * const user = await kit.users.findByEmail('sam@example.test', trx)
     * ```
     */
    findByEmail: async (email: string, trx?: Trx): Promise<AccountUser | null> => {
      const { users } = this.#deps.config
      if (typeof users.findByEmail !== 'function')
        throw new E_ACCOUNT_KIT_INVALID_CONFIGURATION(
          'users.findByEmail',
          'account_kit: users.findByEmail must be a function'
        )
      return users.findByEmail(email, trx)
    },
    /**
     * Lock the configured adapter's user row for the lifetime of the supplied transaction.
     * On SQLite, pass the transaction from `TransactionManager.run` or an Account Kit hook.
     *
     * @example
     * ```ts
     * import db from '@adonisjs/lucid/services/db'
     * import { TransactionManager } from '@kevinjohn/adonisjs-account-kit/transaction'
     *
     * const transactions = new TransactionManager(db)
     * const user = await transactions.run(async (trx) => {
     *   await kit.users.lock(trx, userId)
     *   return kit.users.findById(userId, trx)
     * })
     * ```
     */
    lock: async (trx: Trx, userId: UserId): Promise<void> => {
      assertSQLiteWriterLock(trx)
      await lockUser(trx, this.#deps.config, userId)
    },
  }

  /** Housekeeping for scheduled jobs. */
  readonly maintenance = {
    /**
     * Deletes expired proofs, invitations, social states, browser sign-ins and (with access-token
     * authentication) expired access tokens in batches, returning the per-table counts. Use
     * `pruneWithStatus` to inspect whether a run reached its batch cap.
     *
     * @example
     * ```ts
     * await kit.maintenance.prune({ batchSize: 100 })
     * ```
     */
    prune: (input: PruneInput = {}): Promise<PruneCounts> =>
      pruneExpired(
        this.#deps.db,
        input,
        this.#deps.config.sessionManagement,
        this.#deps.config.authentication
      ),
    /**
     * Deletes expired proofs, invitations, social states, browser sign-ins and (with access-token
     * authentication) expired access tokens in batches, returning both counts and per-table scan
     * completeness. `account-kit:prune` uses the same scan-status runner.
     *
     * @example
     * ```ts
     * const { counts, scans } = await kit.maintenance.pruneWithStatus({ batchSize: 100 })
     * if (scans.some((scan) => scan.status === 'partial' || scan.status === 'unvisited')) {
     *   // Schedule another pass or alert on a growing backlog.
     * }
     * ```
     */
    pruneWithStatus: (input: PruneInput = {}): Promise<PruneResult> =>
      pruneExpiredWithScanStatus(
        this.#deps.db,
        input,
        this.#deps.config.sessionManagement,
        this.#deps.config.authentication
      ),
  }

  /**
   * Shared-store, secret-keyed client budget for managed proof URL requests.
   *
   * @internal
   */
  get managedHttp() {
    return createManagedHttp(this.#deps)
  }

  /**
   * Login, the current account, restrictions, and signed-in devices. Needs the `authentication`
   * config.
   */
  get authentication(): ReturnType<typeof createAuthentication> & {
    /** Where the user is signed in; requires `sessionManagement`. */
    sessions: ReturnType<typeof createSignInManagement>
  } {
    return {
      ...createAuthentication(this.#deps),
      sessions: createSignInManagement(this.#deps),
    }
  }

  /** Self-service signup, for `registration`. */
  readonly registration = {
    /**
     * Creates an account and sends its activation link. `password` may be omitted only when
     * `emailVerification` is enabled with `completionMode: 'set-password'`. In application mode
     * pass a trusted `admit` callback that resolves to allow signup or throws to reject it.
     *
     * @example
     * ```ts
     * await kit.registration.register({ email: 'sam@example.test', password }, (candidate, trx) =>
     *   admission.requireApproval(candidate.email, trx)
     * )
     * ```
     *
     * @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed.
     */
    register: (input: RegistrationInput, admit?: RegistrationAdmission): Promise<AccountUser> =>
      this.#runEnabledCapability('registration', () => register(this.#deps, input, admit)),
  }

  /** Google and GitHub sign-in, linking and recent proof, for `socialAuthentication`. */
  get socialAuthentication(): ReturnType<typeof createSocialIdentity> {
    if (!this.#deps.config.enabled.includes('socialAuthentication'))
      throw new E_ACCOUNT_KIT_CAPABILITY_DISABLED('Social authentication is disabled')
    return createSocialIdentity(this.#deps)
  }

  /** Passwordless sign-in by an email link bound to the requesting client. */
  readonly magicLink = {
    /**
     * Emails a sign-in link. Answers the same way, after `minRequestMs`, whether or not the address
     * has an account.
     *
     * @example
     * ```ts
     * await kit.magicLink.request({ email: 'sam@example.test', clientKey: request.ip(), clientChallenge })
     * ```
     *
     * @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed.
     */
    request: (input: MagicLinkRequestInput): Promise<void> =>
      this.#runEnabledCapability('magicLinkLogin', () => requestMagicLink(this.#deps, input)),
    /**
     * Checks that the stored link exists, is unexpired, and still matches the account's email and
     * active state. This read-only check does not evaluate `canAccess` or guarantee sign-in.
     *
     * @example
     * ```ts
     * await kit.magicLink.inspect({ token })
     * ```
     */
    inspect: (input: MagicLinkInspectInput): Promise<boolean> =>
      this.#runEnabledCapability('magicLinkLogin', () => inspectMagicLink(this.#deps, input)),
    /**
     * Uses the link once and signs the user in through `guard`. The verifier must match the
     * challenge sent with the request.
     *
     * @example
     * ```ts
     * await kit.magicLink.complete({ token, verifier }, requestGuard)
     * ```
     *
     * @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed.
     */
    complete: <Credential>(
      input: MagicLinkCompleteInput,
      guard: AuthenticationGuard<Credential>
    ): Promise<{ account: CurrentAccount; credential: Credential }> =>
      this.#runEnabledCapability('magicLinkLogin', () =>
        completeMagicLink(this.#deps, input, guard)
      ),
  }

  /** Forgot-password links, for `passwordReset`. */
  readonly passwordReset = {
    /**
     * Emails a reset link to a known address. Answers the same way, after `minRequestMs`, whether
     * or not the address has an account.
     *
     * @example
     * ```ts
     * await kit.passwordReset.request({ email: 'sam@example.test', clientKey: request.ip() })
     * ```
     *
     * @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed.
     */
    request: (input: PasswordResetRequestInput): Promise<void> =>
      this.#runEnabledCapability('passwordReset', () => requestPasswordReset(this.#deps, input)),
    /**
     * Whether a reset link is still usable, without using it up.
     *
     * @example
     * ```ts
     * await kit.passwordReset.inspect({ token })
     * ```
     */
    inspect: (input: PasswordResetInspectInput): Promise<boolean> =>
      this.#runEnabledCapability('passwordReset', () => inspectPasswordReset(this.#deps, input)),
    /**
     * Uses the link once, sets the new password, ends older sessions and tokens, and sends the
     * completed notice. Throws `E_ACCOUNT_KIT_INVALID_TOKEN` for a bad link.
     *
     * @example
     * ```ts
     * await kit.passwordReset.reset({ token, password })
     * ```
     *
     * @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed.
     */
    reset: (input: PasswordResetCompleteInput): Promise<AccountUser> =>
      this.#runEnabledCapability('passwordReset', () => completePasswordReset(this.#deps, input)),
  }
  /** Account activation links, for `emailVerification`. */
  readonly emailVerification = {
    /**
     * Ensures an activation link is current, or returns `already_verified`. A `sent` result
     * inside the one-minute resend cooldown reuses the link without delivering another message.
     * An unconfirmed address with a pending change throws `E_ACCOUNT_KIT_UNVERIFIED_EMAIL`.
     *
     * `sent` means a current link exists, not that a message was delivered: a request made while
     * another request's delivery is still running also returns `sent`. If that delivery fails, the
     * cooldown is lifted so the next request replaces the link and delivers again.
     *
     * @example
     * ```ts
     * await kit.emailVerification.send({ userId })
     * ```
     *
     * @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed.
     */
    send: (input: VerificationSendInput): Promise<'sent' | 'already_verified'> =>
      this.#runEnabledCapability('emailVerification', () => sendVerification(this.#deps, input)),
    /**
     * Whether an activation link is still usable, without using it up.
     *
     * @example
     * ```ts
     * await kit.emailVerification.inspect({ token })
     * ```
     */
    inspect: (input: VerificationInspectInput): Promise<boolean> =>
      this.#runEnabledCapability('emailVerification', () => inspectVerification(this.#deps, input)),
    /**
     * Uses the link once and confirms the address. In `'set-password'` mode (default), sets the
     * password and revokes prior sessions; in `'confirm-only'` mode, preserves the existing
     * password and active sessions.
     *
     * @example
     * ```ts
     * await kit.emailVerification.complete({ token, password })
     * ```
     *
     * @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed.
     */
    complete: (input: VerificationCompleteInput): Promise<'verified'> =>
      this.#runEnabledCapability('emailVerification', () =>
        completeVerification(this.#deps, input)
      ),
  }
  /** Invitations with roles, for `invitations`. */
  readonly invitations = {
    /**
     * Invites an address with a role and emails the link; checks `authorize.invite`. Pass
     * `{ deliver: 'manual' }` as the second argument to get `{ invitation, url }` back and email
     * nothing. If a manual call fails after its commit, the link is lost: resend to get a new one.
     *
     * @example
     * ```ts
     * await kit.invitations.send({ actorId, email: 'sam@example.test', role: 'member' })
     * const { url } = await kit.invitations.send(
     *   { actorId, email: 'alex@example.test', role: 'member' },
     *   { deliver: 'manual' }
     * )
     * ```
     *
     * @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed.
     */
    send: ((input: InvitationsSendInput, options?: ManualInvitationDelivery) =>
      this.#runEnabledCapability('invitations', () =>
        sendInvitation(this.#deps, input, options)
      )) as InvitationIssuer<InvitationsSendInput>,
    /**
     * Lists pending invitations a page at a time; checks `authorize.listInvitations`.
     *
     * @example
     * ```ts
     * await kit.invitations.list({ actorId, limit: 20 })
     * ```
     */
    list: (input: InvitationsListInput): Promise<InvitationPage> =>
      this.#runEnabledCapability('invitations', () => paginateInvitations(this.#deps, input)),
    /**
     * The email, role and scope from a valid invitation token, or null, without using the link.
     *
     * @example
     * ```ts
     * await kit.invitations.inspect({ token })
     * ```
     */
    inspect: (
      input: InvitationsInspectInput
    ): Promise<Pick<Invitation, 'email' | 'role' | 'scope'> | null> =>
      this.#runEnabledCapability('invitations', () => inspectInvitation(this.#deps.db, input)),
    /**
     * Uses the invitation token once, creates the account and runs `onInvitationAccepted` in the
     * same transaction. It does not call an actor authorization callback.
     *
     * @example
     * ```ts
     * await kit.invitations.accept({ token, password })
     * ```
     *
     * @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed.
     */
    accept: (input: InvitationsAcceptInput): Promise<AccountUser> =>
      this.#runEnabledCapability('invitations', () => acceptInvitation(this.#deps, input)),
    /**
     * Replaces the invitation's link and emails it again; checks `authorize.manageInvitation` and
     * `authorize.invite` for the invitation's role. Pass `scope` to require the invitation to
     * belong to that scope (`null` for unscoped) before checking `manageInvitation`. Pass
     * `{ deliver: 'manual' }` as the second argument to get `{ invitation, url }` back and email
     * nothing.
     *
     * @example
     * ```ts
     * await kit.invitations.resend({ actorId, invitationId, scope })
     * const { url } = await kit.invitations.resend(
     *   { actorId, invitationId },
     *   { deliver: 'manual' }
     * )
     * ```
     *
     * @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed.
     */
    resend: ((input: InvitationsResendInput, options?: ManualInvitationDelivery) =>
      this.#runEnabledCapability('invitations', () =>
        resendInvitation(this.#deps, input, options)
      )) as InvitationIssuer<InvitationsResendInput>,
    /**
     * Deletes a pending invitation; checks `authorize.manageInvitation`. Pass `scope` to require
     * the invitation to belong to that scope (`null` for unscoped) before checking
     * `manageInvitation`.
     *
     * @example
     * ```ts
     * await kit.invitations.revoke({ actorId, invitationId, scope })
     * ```
     *
     * @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed.
     */
    revoke: (input: InvitationsRevokeInput): Promise<void> =>
      this.#runEnabledCapability('invitations', () => revokeInvitation(this.#deps, input)),
  }
  /**
   * Operator context only: callers with shell access (Ace commands). No actor authorization and no
   * throttles apply; never expose these methods to an HTTP request.
   */
  readonly operator = {
    /**
     * Send an invitation on behalf of the system, without an inviting user. With
     * `onIssuedTransaction`, omit `scope` or pass `null`. The replacement and hook commit together.
     * Keep the hook database-only: SQLite may retry the transaction.
     *
     * @example
     * ```ts
     * await kit.operator.invite({ email: 'sam@example.test', role: 'member', deliver: 'send' })
     * ```
     *
     * @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed.
     */
    invite: (input: OperatorInviteInput): Promise<OperatorInviteResult> =>
      this.#runEnabledCapability('invitations', () => issueOperatorInvitation(this.#deps, input)),
    /**
     * Issue a password reset link for an address, without the public throttle.
     *
     * @example
     * ```ts
     * await kit.operator.resetLink({ email: 'sam@example.test', deliver: 'send' })
     * ```
     *
     * @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed.
     */
    resetLink: (input: OperatorResetLinkInput): Promise<OperatorResetLinkResult> =>
      this.#runEnabledCapability('passwordReset', () => issueOperatorResetLink(this.#deps, input)),
  }
  /**
   * Account settings, for `emailPasswordManagement`. Changes need the current password, or a recent
   * proof for a social-only account.
   */
  readonly emailPasswordManagement = {
    /**
     * Changes the password, ends older sessions and tokens, and sends the changed notice.
     *
     * @example
     * ```ts
     * await kit.emailPasswordManagement.changePassword({ actorId, currentPassword, newPassword })
     * ```
     *
     * @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed.
     */
    changePassword: (input: ChangePasswordInput): Promise<{ revision: string | null }> =>
      this.#runEnabledCapability('emailPasswordManagement', () =>
        changePassword(this.#deps, input)
      ),
    /**
     * Emails a confirmation link to the new address. For an inactive account, corrects the
     * stored address immediately and sends an activation link.
     *
     * A repeat request for the same pending address inside the one-minute cooldown resolves
     * without sending, because a current link exists; that does not prove a message was delivered,
     * since the earlier request's delivery may still be running. If it fails, the cooldown is
     * lifted so the next request replaces the link and delivers again.
     *
     * @example
     * ```ts
     * await kit.emailPasswordManagement.requestEmailChange({ actorId, currentPassword, newEmail: 'new-address@example.test' })
     * ```
     *
     * @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed.
     */
    requestEmailChange: (input: RequestEmailChangeInput): Promise<void> =>
      this.#runEnabledCapability('emailPasswordManagement', () =>
        requestEmailChange(this.#deps, input)
      ),
    /**
     * Updates profile fields and handles address changes. When an inactive account's address is
     * corrected with `keepCurrent`, the result and any committed failure carry its new revision.
     * A repeat address change inside the one-minute cooldown reuses the current link without
     * sending, as `requestEmailChange` does; a failed delivery lifts the cooldown.
     *
     * @example
     * ```ts
     * await kit.emailPasswordManagement.updateProfile({ actorId, currentPassword, registrationData: { displayName: 'Sam Example' } })
     * ```
     *
     * @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed.
     */
    updateProfile: (input: UpdateProfileInput): Promise<UpdateProfileResult> =>
      this.#runEnabledCapability('emailPasswordManagement', () => updateProfile(this.#deps, input)),
    /**
     * Whether an email-change link is still usable, without using it up.
     *
     * @example
     * ```ts
     * await kit.emailPasswordManagement.inspectEmailChange({ token })
     * ```
     */
    inspectEmailChange: (input: InspectEmailChangeInput): Promise<boolean> =>
      this.#runEnabledCapability('emailPasswordManagement', () =>
        inspectEmailChange(this.#deps, input)
      ),
    /**
     * Uses the link once, switches the address, ends older sessions and tokens, and tells the old
     * address.
     *
     * @example
     * ```ts
     * await kit.emailPasswordManagement.completeEmailChange({ token })
     * ```
     *
     * @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed.
     */
    completeEmailChange: (input: CompleteEmailChangeInput): Promise<AccountUser> =>
      this.#runEnabledCapability('emailPasswordManagement', () =>
        completeEmailChange(this.#deps, input)
      ),
  }
  /**
   * Account export and deletion, for `dataExport` and `accountDeletion`. Both need the current
   * password or a recent proof.
   */
  readonly accountData = {
    /**
     * Returns a JSON export of the account, merged with `exportAccountData`. A confirmed commit
     * followed by a failure throws `E_ACCOUNT_KIT_POST_COMMIT` with the complete document in
     * its `account_export` outcome. Rows kept from a previous authentication strategy or a
     * disabled capability are deleted with the account but not exported; see `AccountExport`.
     *
     * @example
     * ```ts
     * await kit.accountData.export({ actorId, currentPassword })
     * ```
     *
     * @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed.
     */
    export: (input: AccountDataInput): Promise<AccountExport> =>
      this.#runEnabledCapability('dataExport', () => exportAccountData(this.#deps, input)),
    /**
     * Deletes the user and every row Account Kit owns, runs `onAccountDeletingTransaction` first,
     * and sends the confirmation email.
     *
     * @example
     * ```ts
     * await kit.accountData.delete({ actorId, currentPassword })
     * ```
     *
     * @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed.
     */
    delete: (input: AccountDataInput): Promise<void> =>
      this.#runEnabledCapability('accountDeletion', () => deleteAccount(this.#deps, input)),
  }
}
