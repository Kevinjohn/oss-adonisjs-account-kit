import { RuntimeException } from '@adonisjs/core/exceptions'
import type { AccountKit } from './account_kit.ts'
import { AccountKitFakeScope } from './account_kit_fake_scope.ts'
import type { AccountKitFake, AccountKitOverrides } from './types_testing.ts'

/** Shares a test scope across the app's container bindings and service export. */
export class AccountKitFakes {
  #overrides?: AccountKitOverrides

  wrap(kit: AccountKit): AccountKit {
    return new Proxy(kit, {
      get: (target, key) => {
        const capability = Reflect.get(target, key, target)
        const overrides = this.#overrides
        if (!overrides || !Object.hasOwn(overrides, key)) return capability
        return { ...capability, ...overrides[key as keyof AccountKitOverrides] }
      },
    })
  }

  install(overrides: AccountKitOverrides): AccountKitFake {
    if (this.#overrides) {
      throw new RuntimeException('Account Kit already has an active test fake for this application')
    }
    this.#overrides = overrides
    return new AccountKitFakeScope(() => {
      this.#overrides = undefined
    })
  }
}
