import type { AccountExport } from './types_operations.ts'

/** The operation-specific data needed to recover from a confirmed commit. */
export type CommittedOperationOutcome =
  | { kind: 'password_change'; revision: string | null }
  | { kind: 'session_revocation'; current: boolean }
  | { kind: 'account_export'; document: AccountExport }

/**
 * A safe HTTP response for an Account Kit error: the status, the headers, the content type and
 * the same `{ errors: [...] }` envelope the managed routes send.
 */
export interface AccountErrorResponse {
  /** The HTTP status. */
  status: number
  /**
   * Headers to set: `Vary: Accept`, `Cache-Control` and, when throttled, `Retry-After`. Append
   * `Vary` to the response's existing value rather than replacing it.
   */
  headers: Record<string, string>
  /** `application/vnd.api+json` when the `Accept` header asks for JSON:API, otherwise JSON. */
  contentType: 'application/json' | 'application/vnd.api+json'
  /**
   * The error entries. A plain JSON entry carries `message`, plus `field` when the error names
   * one; a JSON:API entry carries `title` instead. `committed` marks `E_ACCOUNT_KIT_POST_COMMIT` and `E_ACCOUNT_KIT_DELIVERY`:
   * the change was saved and a later step failed.
   */
  body: {
    errors: Array<
      | { code: string; message: string; committed?: true; field?: string }
      | { code: string; title: string; committed?: true }
    >
  }
}

/** The proof an invalid token was for; picks the per-kind invalid-token code. */
export type ProofKind = 'password' | 'email' | 'invitation' | 'magicLink'

/**
 * Replaces the public wording of a managed response. Receives the stable code and the default
 * message; the status and code cannot change.
 */
export type ManagedMessage = (code: string, defaultMessage: string) => string
