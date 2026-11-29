import { RuntimeException } from '@adonisjs/core/exceptions'
import type { ApplicationService } from '@adonisjs/core/types'
import { AccountKitFakes } from '../account_kit_fakes.ts'
import type { AccountKitFake, AccountKitOverrides } from '../types_testing.ts'

/**
 * Temporarily replace selected methods on the app's Account Kit service. Use `await` to
 * install the fake and `using` to restore the service when the test exits.
 *
 * @example
 * ```ts
 * import app from '@adonisjs/core/services/app'
 * import { fakeAccountKit } from '@kevinjohn/adonisjs-account-kit/testing'
 *
 * using fake = await fakeAccountKit(app, {
 *   emailVerification: { complete: async () => 'verified' },
 * })
 * void fake
 * ```
 */
export async function fakeAccountKit(
  app: ApplicationService,
  overrides: AccountKitOverrides
): Promise<AccountKitFake> {
  if (!app.container.hasBinding(AccountKitFakes)) {
    throw new RuntimeException('Register the Account Kit provider before installing a test fake')
  }
  const fakes = await app.container.make(AccountKitFakes)
  return fakes.install(overrides)
}

export type { AccountKitFake, AccountKitOverrides } from '../types_testing.ts'
