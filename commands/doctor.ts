import { BaseCommand, flags } from '@adonisjs/core/ace'
import { runDoctor } from '../src/doctor.ts'
import { resolveAccountKitConfig } from '../src/config_resolution.ts'

export default class AccountKitDoctor extends BaseCommand {
  static commandName = 'account-kit:doctor'
  static description = 'Check config, limiter, backend origin and database tables for Account Kit'
  static options = { startApp: true }

  @flags.string({ description: 'Backend origin if config omits it' })
  declare appUrl?: string

  async run(): Promise<void> {
    const config = await resolveAccountKitConfig(this.app)
    const nodeEnvironment = this.app.nodeEnvironment
    const environment =
      nodeEnvironment === 'production' || nodeEnvironment === 'test'
        ? nodeEnvironment
        : 'development'
    const limiterBound = this.app.container.hasBinding('limiter.manager')
    let limiterStore: string | undefined
    if (limiterBound) {
      const limiter = await this.app.container.make('limiter.manager')
      const limiterConfig = (
        limiter as {
          config?: {
            default?: string
            stores?: Record<
              string,
              (options: { requests: number; duration: string }) => { name?: string }
            >
          }
        }
      ).config
      const factory = limiterConfig?.default
        ? limiterConfig.stores?.[limiterConfig.default]
        : undefined
      if (typeof factory === 'function') {
        try {
          limiterStore = factory({ requests: 1, duration: '1 min' }).name
        } catch {
          // Leave store unknown if the store factory cannot be instantiated during diagnosis.
        }
      }
    }
    let managedSessionMagicLink = false
    if (
      this.app.container.hasBinding('router') &&
      this.app.container.hasBinding('account_kit.managed_routes')
    ) {
      const router = await this.app.container.make('router')
      const managedRoutes = await this.app.container.make('account_kit.managed_routes')
      const registration = managedRoutes.registration(router)
      managedSessionMagicLink =
        registration?.strategy === 'session' &&
        registration.routes.some((route) => route.name === 'auth.magicLink.request')
    }
    const encryption = this.app.container.hasBinding('encryption')
      ? await this.app.container.make('encryption')
      : undefined
    const checks = await runDoctor({
      config,
      db: await this.app.container.make('lucid.db'),
      limiterBound,
      limiterStore,
      appUrl: this.appUrl,
      environment,
      encryption,
      managedSessionMagicLink,
    })
    for (const check of checks) {
      if (check.ok) this.logger.success(`${check.name}: ${check.detail}`)
      else this.logger.error(`${check.name}: ${check.detail}${check.fix ? `. ${check.fix}` : ''}`)
    }
    if (checks.some((check) => !check.ok)) {
      this.exitCode = 1
      return
    }
    this.logger.info(
      'Unverified: notification callbacks and delivery, credential revocation, and application policy and routes were not exercised.'
    )
    this.logger.info(
      config?.enabled.includes('passwordReset')
        ? 'Smoke test: request and complete a password reset in a disposable account, then check that old credentials fail.'
        : 'Smoke test: use a disposable account to exercise an enabled service operation or application route and verify its callbacks and access policy.'
    )
  }
}
