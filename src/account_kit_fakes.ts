import { RuntimeException } from '@adonisjs/core/exceptions'
import type { AccountKit } from './account_kit.ts'
import { AccountKitFake } from './account_kit_fake.ts'
import type { AccountKitOverrides } from './types_testing.ts'

/** Shares a test scope across the app's container bindings and service export. */
export class AccountKitFakes {
  #overrides?: AccountKitOverrides

  wrap(kit: AccountKit): AccountKit {
    return new Proxy(kit, {
      get: (target, key) => {
        const capability = Reflect.get(target, key, target)
        if (this.#overrides && Object.hasOwn(this.#overrides, key)) {
          return { ...capability, ...this.#overrides[key as keyof AccountKitOverrides] }
        }
        return capability
      },
    })
  }

  install(overrides: AccountKitOverrides): AccountKitFake {
    if (this.#overrides) {
      throw new RuntimeException('Account Kit already has an active test fake for this application')
    }
    this.#overrides = overrides
    return new AccountKitFake(() => {
      this.#overrides = undefined
    })
  }
}
