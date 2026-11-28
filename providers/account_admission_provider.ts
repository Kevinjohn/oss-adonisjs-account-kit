// Binds the admission service in the container from `config/account_kit.ts` and `config/admission.ts`.
import { configProvider } from '@adonisjs/core'
import type { ApplicationService } from '@adonisjs/core/types'
import { AccountKit } from '../src/account_kit.ts'
import { resolveAccountKitConfig } from '../src/config_resolution.ts'
import { E_ACCOUNT_KIT_INVALID_CONFIGURATION } from '../src/errors.ts'
import { AdmissionCallbackConfiguration } from '../src/admission/callback_configuration.ts'
import type { defineConfig as defineAdmissionConfig } from '../src/admission/config.ts'
import { AccountAdmission } from '../src/admission/service.ts'
import type { ResolvedAdmissionConfig } from '../src/admission/types.ts'

declare module '@adonisjs/core/types' {
  interface ContainerBindings {
    'account_kit.admission': AccountAdmission
  }
}

export default class AccountAdmissionProvider {
  constructor(protected app: ApplicationService) {}

  register(): void {
    this.app.container.singleton(
      AdmissionCallbackConfiguration,
      () => new AdmissionCallbackConfiguration()
    )
    this.app.container.singleton(AccountAdmission, async (resolver) => {
      const kit = await resolver.make(AccountKit)
      const db = await resolver.make('lucid.db')
      const accountConfig = await resolveAccountKitConfig(this.app)
      const admissionConfigProvider = this.app.config.get<
        ReturnType<typeof defineAdmissionConfig> | undefined
      >('admission')
      if (!accountConfig)
        throw new E_ACCOUNT_KIT_INVALID_CONFIGURATION(
          'config/account_kit.ts',
          'Invalid "config/account_kit.ts" file. Make sure it exists and exports defineConfig(...)'
        )
      const config = await configProvider.resolve<ResolvedAdmissionConfig>(
        this.app,
        admissionConfigProvider
      )
      if (!config)
        throw new E_ACCOUNT_KIT_INVALID_CONFIGURATION(
          'config/admission.ts',
          'Invalid "config/admission.ts" file. Make sure it exists and exports defineConfig(...)'
        )
      return new AccountAdmission({
        kit,
        db,
        accountConfig,
        config,
      })
    })
    this.app.container.alias('account_kit.admission', AccountAdmission)
  }
}
