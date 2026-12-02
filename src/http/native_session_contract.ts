/** Internal bridge between the Account Kit native guard and its managed request adapter. */
import type { AccountKit } from '../account_kit.ts'
import type { CurrentAccount, CurrentAccountInput } from '../types.ts'

export const establishNativeSession = Symbol('establishNativeSession')
export const terminateNativeSession = Symbol('terminateNativeSession')
export const nativeSessionVerification = Symbol('nativeSessionVerification')

export interface NativeSessionVerification {
  kit: AccountKit
  input: CurrentAccountInput
  account: CurrentAccount
}

export interface NativeSessionGuard<User> {
  [establishNativeSession]?(user: User, revision: string | null, handle?: string): Promise<void>
  [terminateNativeSession]?(): Promise<void>
  [nativeSessionVerification]?(): NativeSessionVerification | undefined
}
