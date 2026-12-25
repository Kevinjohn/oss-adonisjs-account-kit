import type { AccountExport, InvitationPage } from '../types_operations.ts'
import type { CurrentAccount, SignIn } from '../types_authentication.ts'
import type { SensitivePurpose, SocialProviderName } from '../types_social.ts'
import type { ManagedEndpointName } from './route_types.ts'

/** Default request bodies; `:id` and `:provider` values are URL path parameters. */
export interface ManagedRequestBodies {
  'auth.signup': {
    email: string
    password: string
    passwordConfirmation: string
    registrationData?: Record<string, unknown>
  }
  'auth.csrf': undefined
  'auth.login': { email: string; password: string }
  'auth.passwordReset.request': { email: string }
  'auth.passwordReset.inspect': { token: string }
  'auth.passwordReset.complete': {
    token: string
    password: string
    passwordConfirmation: string
  }
  /** `clientChallenge` is required for access-token guards; session guards keep the verifier. */
  'auth.magicLink.request': { email: string; clientChallenge?: string }
  'auth.magicLink.inspect': { token: string }
  /** `verifier` is required for access-token guards; session guards read it from the session. */
  'auth.magicLink.complete': { token: string; verifier?: string }
  'auth.emailVerification.inspect': { token: string }
  /** Only `{ token }` when `emailVerification.completionMode` is `'confirm-only'`. */
  'auth.emailVerification.complete':
    { token: string; password: string; passwordConfirmation: string } | { token: string }
  'auth.invitation.inspect': { token: string }
  'auth.invitation.accept': {
    token: string
    password: string
    passwordConfirmation: string
    registrationData?: Record<string, unknown>
  }
  'auth.emailChange.inspect': { token: string }
  'auth.emailChange.complete': { token: string }
  'account.credential.revoke': undefined
  'account.profile.show': undefined
  'account.profile.update': {
    currentPassword?: string
    recentProof?: string
    email?: string
    registrationData?: Record<string, unknown>
  }
  'account.password.change': {
    currentPassword?: string
    recentProof?: string
    newPassword: string
    newPasswordConfirmation: string
  }
  'account.emailVerification.send': undefined
  'account.invitation.send': { email: string; role: string; scope?: string }
  'account.invitation.list': undefined
  'account.invitation.resend': undefined
  'account.invitation.revoke': undefined
  'auth.oauth.redirect': {
    intent?: 'login' | 'link' | 'reauth'
    purpose?: SensitivePurpose
    proof?: string
    clientChallenge?: string
  }
  'auth.oauth.callback': undefined
  'auth.oauth.complete': {
    code: string
    state: string
    intent?: 'login' | 'link' | 'reauth' | 'confirm'
  }
  'auth.oauth.registration': { continuation: string; email?: string; registrationData?: unknown }
  'auth.oauth.confirmation': { verificationToken: string; clientChallenge?: string }
  'auth.oauth.token': { code: string; verifier: string }
  'auth.methods': undefined
  'account.socialProof.password': {
    password: string
    purpose: SensitivePurpose
  }
  'account.socialIdentities.list': undefined
  'account.socialIdentities.unlink': { proof: string }
  'account.sessions.list': undefined
  'account.sessions.revoke': undefined
  'account.sessions.revokeOthers': undefined
  'account.sessions.revokeAll': undefined
  'account.data.export': { currentPassword?: string; recentProof?: string }
  'account.delete': { currentPassword?: string; recentProof?: string }
}

/** The JSON request body of one managed endpoint. */
export type ManagedRequestBody<Name extends ManagedEndpointName> = ManagedRequestBodies[Name]

/** Query parameters are separate from JSON request bodies. */
export interface ManagedQueries {
  'auth.signup': undefined
  'auth.csrf': undefined
  'auth.login': undefined
  'auth.passwordReset.request': undefined
  'auth.passwordReset.inspect': undefined
  'auth.passwordReset.complete': undefined
  'auth.magicLink.request': undefined
  'auth.magicLink.inspect': undefined
  'auth.magicLink.complete': undefined
  'auth.emailVerification.inspect': undefined
  'auth.emailVerification.complete': undefined
  'auth.invitation.inspect': undefined
  'auth.invitation.accept': undefined
  'auth.emailChange.inspect': undefined
  'auth.emailChange.complete': undefined
  'auth.oauth.redirect': undefined
  'auth.oauth.callback':
    | { code: string; state: string; error?: never }
    | { error: string; state?: string; code?: string }
  'auth.oauth.complete': undefined
  'auth.oauth.registration': undefined
  'auth.oauth.confirmation': undefined
  'auth.oauth.token': undefined
  'auth.methods': undefined
  'account.credential.revoke': undefined
  'account.profile.show': undefined
  'account.profile.update': undefined
  'account.password.change': undefined
  'account.emailVerification.send': undefined
  'account.invitation.send': undefined
  'account.invitation.list': { limit?: number; cursor?: string; scope?: string }
  'account.invitation.resend': undefined
  'account.invitation.revoke': undefined
  'account.socialProof.password': undefined
  'account.socialIdentities.list': undefined
  'account.socialIdentities.unlink': undefined
  'account.sessions.list': undefined
  'account.sessions.revoke': undefined
  'account.sessions.revokeOthers': undefined
  'account.sessions.revokeAll': undefined
  'account.data.export': undefined
  'account.delete': undefined
}

/** The query parameters of one managed endpoint. */
export type ManagedQuery<Name extends ManagedEndpointName> = ManagedQueries[Name]

/** A write committed, but a post-commit callback or delivery failed. */
export interface ManagedCommittedSuccess {
  committed: true
}

/** The response body of a social sign-in step. */
export type ManagedSocialFlowBody =
  | ManagedCommittedSuccess
  | { status: 'linked' | 'new'; account: CurrentAccount }
  | { status: 'linked' | 'new'; code: string }
  | { status: 'linked' | 'new' }
  | { status: 'new'; continuation: string }
  | { status: 'new'; emailVerificationRequired: true }
  | { status: 'link_required' }
  | { status: 'reauthenticated'; proof: string }

/** Base response bodies before application-owned account representation is added. */
export interface ManagedSuccessBodies {
  'auth.signup':
    | { account: CurrentAccount; token?: string }
    | { registered: true; authenticated: false }
    | { message: string }
    | ManagedCommittedSuccess
  'auth.csrf': { csrfToken: string }
  'auth.login': { account: CurrentAccount; token?: string } | ManagedCommittedSuccess
  'auth.passwordReset.request': { message: string } | ManagedCommittedSuccess
  'auth.passwordReset.inspect': { valid: true }
  'auth.passwordReset.complete': { reset: true } | ManagedCommittedSuccess
  'auth.magicLink.request': { message: string } | ManagedCommittedSuccess
  'auth.magicLink.inspect': { valid: true }
  'auth.magicLink.complete': { account: CurrentAccount; token?: string } | ManagedCommittedSuccess
  'auth.emailVerification.inspect': { valid: true }
  'auth.emailVerification.complete': { verified: true } | ManagedCommittedSuccess
  'auth.invitation.inspect': { email: string; role: string; scope: string | null }
  'auth.invitation.accept': { account: CurrentAccount } | ManagedCommittedSuccess
  'auth.emailChange.inspect': { valid: true }
  'auth.emailChange.complete': { account: CurrentAccount } | ManagedCommittedSuccess
  'account.credential.revoke': undefined | ManagedCommittedSuccess
  'account.profile.show': { account: CurrentAccount }
  'account.profile.update': { account: CurrentAccount } | ManagedCommittedSuccess
  'account.password.change': { changed: true } | ManagedCommittedSuccess
  'account.emailVerification.send':
    { result: 'sent' | 'already_verified' } | ManagedCommittedSuccess
  'account.invitation.send': { id: number } | ManagedCommittedSuccess
  'account.invitation.list': InvitationPage
  'account.invitation.resend': { id: number } | ManagedCommittedSuccess
  'account.invitation.revoke': undefined | ManagedCommittedSuccess
  'auth.oauth.redirect': { authorizationUrl: string } | ManagedCommittedSuccess
  'auth.oauth.callback': ManagedSocialFlowBody
  'auth.oauth.complete': ManagedSocialFlowBody
  'auth.oauth.registration': ManagedSocialFlowBody
  'auth.oauth.confirmation': { authorizationUrl: string } | ManagedCommittedSuccess
  'auth.oauth.token': { account: CurrentAccount; token: string } | ManagedCommittedSuccess
  'auth.methods': {
    providers: readonly SocialProviderName[]
    lastUsedMethod: 'password' | SocialProviderName | null
  }
  'account.socialProof.password': { proof: string } | ManagedCommittedSuccess
  'account.socialIdentities.list': {
    identities: Array<{
      id: number
      provider: SocialProviderName
      email: string | null
      emailVerified: boolean
    }>
  }
  'account.socialIdentities.unlink': undefined | ManagedCommittedSuccess
  'account.sessions.list': { sessions: SignIn[] }
  'account.sessions.revoke': undefined | ManagedCommittedSuccess
  'account.sessions.revokeOthers': { count: number } | ManagedCommittedSuccess
  'account.sessions.revokeAll': undefined | ManagedCommittedSuccess
  'account.data.export': AccountExport | ManagedCommittedSuccess
  'account.delete': undefined | ManagedCommittedSuccess
}

/** The success response body of one managed endpoint. */
export type ManagedSuccessBody<Name extends ManagedEndpointName> = ManagedSuccessBodies[Name]

/**
 * The error body of a managed endpoint: package errors (`{ code, message }`), validation and
 * package rule-violation errors (`{ field, rule, message }`), or JSON:API (`{ code, title }`, with
 * `source.pointer` for field errors) when requested. `committed` marks committed follow-up errors.
 */
export interface ManagedErrorBody {
  errors: Array<
    | { code: string; message: string; committed?: true; field?: string }
    | {
        field: string
        rule: string
        message: string
        meta?: Record<string, unknown>
        index?: number
      }
    | {
        code: string
        title: string
        committed?: true
        source?: { pointer: string }
        meta?: Record<string, unknown>
      }
  >
}
