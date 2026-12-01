import { RuntimeException } from '@adonisjs/core/exceptions'
import type { AccountKit } from './account_kit.ts'
import { E_ACCOUNT_KIT_CAPABILITY_DISABLED } from './errors.ts'
import { AccountKitFakeScope } from './account_kit_fake_scope.ts'
import type { AccountKitFake, AccountKitOverrides } from './types_testing.ts'

/** Shares a test scope across the app's container bindings and service export. */
export class AccountKitFakes {
  #overrides?: AccountKitOverrides

  wrap(kit: AccountKit): AccountKit {
    return new Proxy(kit, {
      get: (target, key) => {
        const overrides = this.#overrides
        if (!overrides || !Object.hasOwn(overrides, key)) return Reflect.get(target, key, target)

        if (key === 'socialAuthentication' && overrides.socialAuthentication) {
          let social: AccountKit['socialAuthentication']
          try {
            social = target.socialAuthentication
          } catch (error) {
            if (!(error instanceof E_ACCOUNT_KIT_CAPABILITY_DISABLED)) throw error
            return new Proxy(
              { ...overrides.socialAuthentication },
              {
                get(fake, method, receiver) {
                  if (Reflect.has(fake, method)) return Reflect.get(fake, method, receiver)
                  throw error
                },
              }
            )
          }
          return { ...social, ...overrides.socialAuthentication }
        }
        if (key === 'authentication' && overrides.authentication) {
          const authentication = target.authentication
          const { sessions, ...methods } = overrides.authentication
          return {
            ...authentication,
            ...methods,
            sessions: { ...authentication.sessions, ...sessions },
          }
        }
        const fake = overrides[key as keyof AccountKitOverrides]
        const capability = Reflect.get(target, key, target)
        return fake ? { ...capability, ...fake } : capability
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
