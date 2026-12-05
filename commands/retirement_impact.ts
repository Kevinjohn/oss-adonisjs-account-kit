import { E_ACCOUNT_KIT_INVALID_PROVIDERS_FLAG } from '../src/errors.ts'
import { BaseCommand, flags } from '@adonisjs/core/ace'
import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import { AccountKit } from '../src/account_kit.ts'
import { isSocialProviderName, socialProviderNames } from '../src/social_providers.ts'
import type { SocialProviderName } from '../src/types.ts'

/** Omit the flag to keep configured providers. Only `none` retires all of them. */
function parseProviders(value?: string): SocialProviderName[] | undefined {
  if (value === undefined) return undefined
  if (value.trim() === 'none') return []
  const names = value
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean)
  const usage = `use a comma-separated list of ${socialProviderNames.join(', ')}, or none`
  if (names.length === 0)
    throw new E_ACCOUNT_KIT_INVALID_PROVIDERS_FLAG(
      `Invalid --providers: the list is empty; ${usage}`
    )
  for (const [index, name] of names.entries()) {
    if (!isSocialProviderName(name))
      throw new E_ACCOUNT_KIT_INVALID_PROVIDERS_FLAG(
        `Invalid --providers: the list contains an unsupported provider; ${usage}`
      )
    if (names.indexOf(name) !== index)
      throw new E_ACCOUNT_KIT_INVALID_PROVIDERS_FLAG(
        `Invalid --providers: ${name} is listed more than once; ${usage}`
      )
  }
  return names as SocialProviderName[]
}

const invalidRetirementFlags = 'E_ACCOUNT_KIT_INVALID_RETIREMENT_FLAGS'

/** Booted, read-only inventory for proposed login-method retirement. */
export default class RetirementImpact extends BaseCommand {
  static commandName = 'account-kit:retirement-impact'
  static description = 'Count accounts affected by retiring login methods'
  static options = { startApp: true }

  @flags.boolean({ description: 'Return the structured result without printing it' })
  declare quiet: boolean

  @flags.boolean({
    description: 'With --quiet, skip account enumeration when no current method is being retired',
  })
  declare onlyWhenRetiring: boolean

  @flags.boolean({ description: 'Password login remains enabled after this change' })
  declare keepPasswordLogin: boolean

  @flags.boolean({
    description:
      'Magic-link login remains enabled after this change (defaults to password-login policy)',
    showNegatedVariantInHelp: true,
  })
  declare keepMagicLinkLogin?: boolean

  @flags.string({
    description: 'Comma-separated provider names remaining after this change, or none',
    allowEmptyValue: true,
  })
  declare providers?: string

  impact: Awaited<ReturnType<AccountKit['authentication']['retirementImpact']>> | null = null
  failure: 'inventory_unavailable' | 'invalid_providers' | 'invalid_flags' | null = null

  async run(): Promise<void> {
    if (this.onlyWhenRetiring && !this.quiet)
      throw new InvalidArgumentsException('--only-when-retiring requires --quiet', {
        code: invalidRetirementFlags,
      })
    const providers = parseProviders(this.providers)
    const kit = await this.app.container.make(AccountKit)
    this.impact = await kit.authentication.retirementImpact({
      passwordLogin: this.keepPasswordLogin === true,
      ...(typeof this.keepMagicLinkLogin === 'boolean'
        ? { magicLinkLogin: this.keepMagicLinkLogin }
        : {}),
      providers,
      ...(this.onlyWhenRetiring ? { onlyWhenRetiring: true } : {}),
    })
    if (!this.quiet) this.logger.log(JSON.stringify(this.impact))
  }

  completed(): boolean {
    if (this.exitCode === 0) return false
    const error: unknown = this.error
    if (error instanceof E_ACCOUNT_KIT_INVALID_PROVIDERS_FLAG) {
      this.failure = 'invalid_providers'
      if (!this.quiet) this.logger.error(error.message)
    } else if (
      error instanceof InvalidArgumentsException &&
      error.code === invalidRetirementFlags
    ) {
      this.failure = 'invalid_flags'
      this.logger.error(error.message)
    } else {
      this.failure = 'inventory_unavailable'
      if (!this.quiet)
        this.logger.error(
          'Account inventory unavailable; verify Account Kit configuration and database access'
        )
    }
    return true
  }
}
