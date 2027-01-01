import type { AccountKit } from './account_kit.ts'
import type { Invitation, Trx, UsersAdapter, NotificationCallbacks } from './types_foundation.ts'
import type {
  InvitationsResendInput,
  InvitationsSendInput,
  ManualInvitationDelivery,
  ManualInvitationResult,
} from './types_operations.ts'

/**
 * What the adapter contract suite needs to test your users adapter: the adapter, a way to run
 * transactions, and probes for stored passwords and row locks.
 */
export interface AdapterContractFixture {
  adapter: UsersAdapter
  /** Run the callback in a transaction and commit it when it returns. */
  transaction<T>(callback: (trx: Trx) => Promise<T>): Promise<T>
  /** Return the stored password value so the contract can reject plaintext persistence. */
  storedPassword(id: number | string): Promise<string | null>
  /** Check a plaintext password against the stored value, with the application's hasher. */
  verifyPassword(stored: string, password: string): Promise<boolean>
  /** Hold the package-owned user lock while an independent writer targets that physical row. */
  assertLockBlocksWriter(
    id: number | string,
    acquireLock: (trx: Trx) => Promise<unknown>
  ): Promise<void>
  /** Acquire the package-owned user lock from adapter metadata, not through the adapter. */
  acquireAccountLock(id: number | string, trx: Trx): Promise<void>
  emailPrefix?: string
  registrationData?: unknown
  /** Set when the adapter stores string ids; the contract then checks they round-trip as strings. */
  stringIds?: boolean
  /** Exercise updateRegistrationData: the data to send and a reader for the stored result. */
  registrationUpdate?: {
    /** The registration data to send. */
    data: Record<string, unknown>
    /** Read the stored registration data back for the given user id. */
    read(id: number | string): Promise<unknown>
    /** What `read` should return after the update. */
    expected: unknown
  }
}

/** The name of a notification callback, such as `passwordResetProvision`. */
export type NotificationKind = keyof NotificationCallbacks

/** One notification recorded by `captureNotifications`. */
export interface CapturedNotification {
  kind: NotificationKind
  /** The address the built-in mail notifications would send this message to. */
  to: string
  actionUrl?: string
  /** The proof token from the action URL: its `token` query value, else its last path segment. */
  token?: string
  /** The raw callback arguments, for assertions on users, invitations and contexts. */
  args: unknown[]
}

/** Partial capability namespaces used by the Account Kit service fake. */
export type AccountKitOverrides = {
  [
    Capability in Exclude<keyof AccountKit, 'managedHttp' | 'authentication' | 'invitations'>
  ]?: Partial<AccountKit[Capability]>
} & {
  invitations?: Partial<Omit<AccountKit['invitations'], 'send' | 'resend'>> & {
    /** One function fakes default and manual calls; return what the test's calls expect. */
    send?: (
      input: InvitationsSendInput,
      options?: ManualInvitationDelivery
    ) => Promise<Invitation | ManualInvitationResult>
    /** One function fakes default and manual calls; return what the test's calls expect. */
    resend?: (
      input: InvitationsResendInput,
      options?: ManualInvitationDelivery
    ) => Promise<Invitation | ManualInvitationResult>
  }
  authentication?: Partial<Omit<AccountKit['authentication'], 'sessions'>> & {
    sessions?: Partial<AccountKit['authentication']['sessions']>
  }
}

/** A test scope that restores the original Account Kit service when disposed. */
export interface AccountKitFake extends Disposable {
  /**
   * Restore the original methods early. Subsequent calls have no effect.
   *
   * @example
   * ```ts
   * fake.restore()
   * ```
   */
  restore(): void

  /**
   * Restores the service when a `using` binding leaves scope.
   *
   * @example
   * ```ts
   * fake[Symbol.dispose]()
   * ```
   */
  [Symbol.dispose](): void
}
