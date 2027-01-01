import type { TokenId, UserId, AccountUser, Invitation, Trx } from './types.ts'

/**
 * Input for `registration.register`. `registrationData` is untrusted and goes through
 * `registration.mapFields`.
 */
export interface RegistrationInput {
  email: string
  /**
   * The initial password. May be omitted only when `emailVerification` is enabled with
   * `completionMode: 'set-password'` (email-first signup, where the user sets their password on
   * verification).
   */
  password?: string
  /** Trusted application terms to reject inside the new password. */
  contextWords?: readonly string[]
  /** Untrusted extra fields, passed to `registration.mapFields`. */
  registrationData?: unknown
}

/**
 * A trusted signup policy for `registration.register`. Resolve to admit the normalised email
 * or throw to reject it. Use the supplied transaction for application writes.
 */
export type RegistrationAdmission = (input: { email: string }, trx: Trx) => Promise<void>

/** How an operator command delivers its link: `send` emails it, `print` returns it. */
export type OperatorDelivery = 'send' | 'print'

/** Input for `operator.invite`. */
export interface OperatorInviteInput {
  email: string
  /** The role to grant on acceptance. */
  role: string
  /** The team or workspace the invitation is for; omit for an unscoped invitation. */
  scope?: string | null
  /** `send` notifies the invitee; `print` returns the acceptance URL instead. */
  deliver: OperatorDelivery
  /** Writes companion state before commit. Requires `scope` to be omitted or null. */
  onIssuedTransaction?: (invitation: Invitation, trx: Trx) => Promise<void>
}

/** Input for `operator.resetLink`. */
export interface OperatorResetLinkInput {
  email: string
  /** `send` emails the link; `print` returns it. */
  deliver: OperatorDelivery
}

/** A committed follow-up failure, reduced to safe fields: no cause, stack, or URL. */
export interface OperatorFault {
  name: string
  message: string
}

/** The invitation, its URL when printed, and any follow-up failure after commit. */
export interface OperatorInviteResult {
  invitation: Invitation
  /** The acceptance link, when `deliver` was `print`. */
  url?: string
  /** A failure after the invitation was saved, such as a failed email. */
  fault?: OperatorFault
}

/** The user, the reset URL when printed, and any follow-up failure after commit. */
export interface OperatorResetLinkResult {
  user: AccountUser
  /** The reset link, when `deliver` was `print`. */
  url?: string
  /** A failure after the link was saved, such as a failed email. */
  fault?: OperatorFault
}

/**
 * One page of invitations. Pass `nextCursor` as `cursor` for the next page; null means there are no
 * more.
 */
export interface InvitationPage {
  items: Invitation[]
  /** Pass as `cursor` for the next page; null on the last page. */
  nextCursor: string | null
}

/**
 * Input for `passwordReset.request`. `clientKey` is a trusted client identity such as the request
 * IP.
 */
export interface PasswordResetRequestInput {
  /** The address the user typed. */
  email: string
  /**
   * A trusted client identity for rate limits, normally `request.ip()` behind configured trusted
   * proxies.
   */
  clientKey: string
}

/** Input for `passwordReset.inspect`. */
export interface PasswordResetInspectInput {
  /** The proof token from the link. */
  token: string
}

/** Input for `passwordReset.reset`. */
export interface PasswordResetCompleteInput {
  /** The proof token from the link. */
  token: string
  /** The new password. Checked against `passwordPolicy`. */
  password: string
  /** Trusted application terms to reject inside the new password. */
  contextWords?: readonly string[]
}

/** Input for `magicLink.request`. */
export interface MagicLinkRequestInput {
  /** The address the user typed. */
  email: string
  /** A trusted client identity for rate limits, normally `request.ip()`. */
  clientKey: string
  /** Base64url SHA-256 of a verifier the requesting client keeps; 43 characters. */
  clientChallenge: string
}

/** Input for `magicLink.inspect`. */
export interface MagicLinkInspectInput {
  /** The proof token from the link. */
  token: string
}

/** Input for `magicLink.complete`. */
export interface MagicLinkCompleteInput {
  /** The proof token from the link. */
  token: string
  /** The verifier whose challenge was sent with the request. */
  verifier: string
}

/** Input for `emailVerification.send`. */
export interface VerificationSendInput {
  /** The account whose activation link is issued or reused during the one-minute cooldown. */
  userId: UserId
}

/** Input for `emailVerification.inspect`. */
export interface VerificationInspectInput {
  /** The proof token from the link. */
  token: string
}

/**
 * Input for `emailVerification.complete`. Requires `password` in `'set-password'` mode (default);
 * omit `password` in `'confirm-only'` mode.
 */
export interface VerificationCompleteInput {
  /** The proof token from the link. */
  token: string
  /**
   * The password to set on activation. Required in `'set-password'` mode (checked against
   * `passwordPolicy`); must be omitted in `'confirm-only'` mode.
   */
  password?: string
  /** Trusted application terms to reject inside the new password. */
  contextWords?: readonly string[]
}

/** Input for `invitations.send`. */
export interface InvitationsSendInput {
  /** The signed-in user sending the invitation. */
  actorId: UserId
  /** The address to invite. */
  email: string
  /** The role to grant on acceptance. */
  role: string
  /** The team or workspace the invitation is for; omit for an unscoped invitation. */
  scope?: string | null
}

/** Input for `invitations.list`. `limit` defaults to 25, at most 100. */
export interface InvitationsListInput {
  /** The signed-in user listing invitations. */
  actorId: UserId
  /** Page size. Default 25, at most 100. */
  limit?: number
  /** `nextCursor` from the previous page. */
  cursor?: string
  /** Only this scope (`null` for unscoped invitations); omit to list every scope. */
  scope?: string | null
}

/** Input for `invitations.inspect`. */
export interface InvitationsInspectInput {
  /** The proof token from the link. */
  token: string
}

/** Input for `invitations.accept`. */
export interface InvitationsAcceptInput {
  /** The proof token from the link. */
  token: string
  /** The new account's password. Checked against `passwordPolicy`. */
  password: string
  /** Trusted application terms to reject inside the new password. */
  contextWords?: readonly string[]
  /** Untrusted extra fields, passed to `registration.mapFields`. */
  registrationData?: unknown
}

/** Input for `invitations.resend`. */
export interface InvitationsResendInput {
  /** The signed-in user resending. */
  actorId: UserId
  /** The invitation to resend. */
  invitationId: number
  /** Require the invitation to belong to this scope (`null` for unscoped); omit to match any scope. */
  scope?: string | null
}

/**
 * Second argument of `invitations.send` and `invitations.resend` that returns the link instead of
 * emailing it. It is separate from the input so that a request body spread into the input cannot
 * ask for the link.
 */
export interface ManualInvitationDelivery {
  deliver: 'manual'
}

/** The invitation and its link, when the caller delivers the link itself. */
export interface ManualInvitationResult {
  invitation: Invitation
  /**
   * The acceptance link. Whoever holds it can create the account for the invited address, so show
   * it once, only to someone you trust with that, and never log it.
   */
  url: string
}

/** The call signatures of `invitations.send` and `invitations.resend`. */
export interface InvitationIssuer<Input> {
  /**
   * Returns the link for the caller to deliver, without calling `notify.invitationProvision`.
   *
   * @example
   * ```ts
   * const { invitation, url } = await kit.invitations.send(input, { deliver: 'manual' })
   * ```
   */
  (input: Input, options: ManualInvitationDelivery): Promise<ManualInvitationResult>
  /**
   * Delivers the link through `notify.invitationProvision` and never returns it.
   *
   * @example
   * ```ts
   * const invitation = await kit.invitations.send(input)
   * ```
   */
  (input: Input): Promise<Invitation>
}

/** Input for `invitations.revoke`. */
export interface InvitationsRevokeInput {
  /** The signed-in user revoking. */
  actorId: UserId
  /** The invitation to revoke. */
  invitationId: number
  /** Require the invitation to belong to this scope (`null` for unscoped); omit to match any scope. */
  scope?: string | null
}

/**
 * Input for `emailPasswordManagement.changePassword`. Give `currentPassword`, or `recentProof` for
 * a social-only account.
 */
export interface ChangePasswordInput {
  /** The signed-in user. */
  actorId: UserId
  /** The user's current password. */
  currentPassword?: string
  /** Purpose-bound proof issued by a fresh provider reauthentication for social-only accounts. */
  recentProof?: string
  /** The new password. Checked against `passwordPolicy`. */
  newPassword: string
  /** Trusted application terms to reject inside the new password. */
  contextWords?: readonly string[]
  /**
   * The caller's own sign-in, from `authentication.current` input, to keep while every other one
   * ends. Token deletion is scoped to `actorId` and the configured `authentication.tokenType`, so
   * a `tokenId` belonging to another account or swapped with a `userId` cannot keep or affect
   * another account's token. A handle or id that matches nothing ends every sign-in.
   */
  keepCurrent?: { sessionHandle?: string; tokenId?: TokenId }
}

/**
 * Input for `emailPasswordManagement.requestEmailChange`. Give `currentPassword`, or `recentProof`
 * for a social-only account.
 */
export interface RequestEmailChangeInput {
  /** The signed-in user. */
  actorId: UserId
  /** The user's current password. */
  currentPassword?: string
  /** A purpose-bound proof, for a social-only account. */
  recentProof?: string
  /** The address to switch to once confirmed. */
  newEmail: string
}

/**
 * Input for `emailPasswordManagement.updateProfile`. Every update, including profile-only fields,
 * needs `currentPassword`, or purpose-bound `recentProof` for a social-only account.
 */
export interface UpdateProfileInput {
  /** The signed-in user. */
  actorId: UserId
  /** The user's current password, including when only `registrationData` changes. */
  currentPassword?: string
  /** A purpose-bound proof, for a social-only account. */
  recentProof?: string
  /** A new address; starts an email change when it differs. */
  email?: string
  /** Untrusted extra fields, passed to `registration.mapFields`. */
  registrationData?: unknown
  /**
   * The caller's own sign-in, from `authentication.current` input. A new address on an account
   * that is not yet active ends every other sign-in and keeps this one. Token deletion is scoped
   * to `actorId` and the configured `authentication.tokenType`, so a `tokenId` belonging to
   * another account or swapped with a `userId` cannot keep or affect another account's token.
   */
  keepCurrent?: { sessionHandle?: string; tokenId?: TokenId }
}

/** Updated account fields. A kept sign-in receives the revision committed by an address correction. */
export interface UpdateProfileResult extends AccountUser {
  /** Present when an inactive account's address was corrected with `keepCurrent` and authentication is configured. */
  revision?: string | null
}

/** Input for `emailPasswordManagement.completeEmailChange`. */
export interface CompleteEmailChangeInput {
  /** The proof token from the link. */
  token: string
}

/** Input for `emailPasswordManagement.inspectEmailChange`. */
export interface InspectEmailChangeInput {
  /** The proof token from the link. */
  token: string
}

/** Fresh re-authentication for export and deletion, as for a password change. */
export interface AccountDataInput {
  /** The signed-in user. */
  actorId: UserId
  /** The user's current password. */
  currentPassword?: string
  /** Purpose-bound proof (`account_export` or `account_delete`) for password-less accounts. */
  recentProof?: string
}

/**
 * Version 1 of the account export document. Timestamps are ISO 8601 UTC strings.
 *
 * It covers what the current configuration exposes. Account deletion removes more: rows kept from a previous authentication strategy or a disabled capability (access tokens after
 * a switch to sessions, signed-in devices without `sessionManagement`) are deleted with the account
 * but not exported. Deleting old access tokens needs an `authentication` config that still names
 * their table and type.
 */
export interface AccountExport {
  /** Stable document identifier, independent of the installed package name. */
  format: 'adonisjs-account-kit/export'
  version: 1
  generatedAt: string
  account: {
    id: UserId
    email: string
    unverifiedEmail: string | null
    emailVerifiedAt: string | null
    hasPassword: boolean
    credentialsChangedAt: string | null
  }
  socialIdentities: Array<{
    provider: string
    providerUserId: string
    email: string | null
    emailVerified: boolean
    name: string | null
    nickname: string | null
    avatarUrl: string | null
    confirmedAt: string | null
    createdAt: string
  }>
  invitationsSent: Array<{
    email: string
    role: string
    scope: string | null
    createdAt: string
    expiresAt: string
  }>
  /** Present only for the access-token strategy. */
  accessTokens?: Array<{
    id: number | string
    name: string | null
    createdAt: string | null
    lastUsedAt: string | null
    expiresAt: string | null
  }>
  /** Present only for the session strategy with `sessionManagement`: the recorded signed-in devices. */
  sessions?: Array<{
    id: number
    label: string | null
    createdAt: string
    lastSeenAt: string
    expiresAt: string
  }>
  pending: { passwordReset: boolean; emailVerification: boolean; emailChange: string | null }
  application: unknown
}
