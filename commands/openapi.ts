import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { BaseCommand, flags } from '@adonisjs/core/ace'
import { configProvider } from '@adonisjs/core'
import { InvalidArgumentsException, RuntimeException } from '@adonisjs/core/exceptions'
import { emailVerificationCompletionModes } from '../src/config_email_verification.ts'
import { generateManagedOpenApi } from '../src/http/openapi.ts'
import type { ResolvedConfig } from '../src/types_configuration.ts'

const openApiErrorCode = 'E_ACCOUNT_KIT_OPENAPI_COMMAND'

function openApiError(message: string, cause?: unknown): RuntimeException {
  return new RuntimeException(message, { cause, code: openApiErrorCode })
}

export default class ManagedOpenApi extends BaseCommand {
  static commandName = 'account-kit:openapi'
  static description = 'Print an OpenAPI 3.1 document for the registered managed routes'
  static options = { startApp: true }

  @flags.string({ description: 'Write the document to this file instead of stdout' })
  declare output?: string

  @flags.string({ description: 'Document title (defaults to the package name)' })
  declare title?: string

  @flags.string({
    flagName: 'api-version',
    description: 'Document version (defaults to the package version)',
  })
  declare apiVersion?: string

  async run(): Promise<void> {
    const router = await this.app.container.make('router')
    // Routes are queued until commit; committing also runs the managed collision checks.
    try {
      if (!router.commited) router.commit()
    } catch (cause) {
      throw openApiError('Cannot commit application routes for OpenAPI', cause)
    }
    const managedRoutes = await this.app.container.make('account_kit.managed_routes')
    const registration = managedRoutes.registration(router)
    if (!registration)
      throw openApiError(
        'No Account Kit managed routes are registered. Register them with ManagedRoutes.register in start/routes.ts.'
      )
    const host = await this.#readHostMetadata()
    const sessionCookieName = await this.#readSessionCookieName()
    const config = await this.#readEmailVerificationConfig()
    let document
    try {
      document = generateManagedOpenApi({
        registration,
        info: {
          title: this.title ?? host.name ?? 'Account API',
          version: this.apiVersion ?? host.version ?? '0.0.0',
        },
        sessionCookieName,
        config,
      })
    } catch (cause) {
      if (!(cause instanceof InvalidArgumentsException)) throw cause
      throw openApiError(cause.message, cause)
    }
    const json = `${JSON.stringify(document, null, 2)}\n`
    if (!this.output) {
      this.logger.log(json.trimEnd())
      return
    }
    const target = resolve(this.app.makePath(), this.output)
    try {
      await writeFile(target, json)
    } catch (cause) {
      throw openApiError(`Cannot write OpenAPI document to ${target}`, cause)
    }
    this.logger.success(`Wrote ${target}`)
  }

  completed(): boolean {
    const error: unknown = this.error
    if (!(error instanceof RuntimeException) || error.code !== openApiErrorCode) return false
    this.logger.error(error.message)
    return true
  }

  async #readHostMetadata(): Promise<{ name?: string; version?: string }> {
    let source: string
    try {
      source = await readFile(this.app.makePath('package.json'), 'utf8')
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return {}
      throw openApiError('Cannot read package.json for OpenAPI metadata', cause)
    }
    const invalid =
      'Invalid package.json for OpenAPI metadata; provide a JSON object with string name and version fields when set'
    let parsed: unknown
    try {
      parsed = JSON.parse(source)
    } catch (cause) {
      if (!(cause instanceof SyntaxError)) throw cause
      throw openApiError(invalid, cause)
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw openApiError(invalid)
    const { name, version } = parsed as { name?: unknown; version?: unknown }
    if (
      (name !== undefined && typeof name !== 'string') ||
      (version !== undefined && typeof version !== 'string')
    )
      throw openApiError(invalid)
    return { name, version }
  }

  /** `config/session.ts` exports a lazy config provider, so it must be resolved for the name. */
  async #readSessionCookieName(): Promise<string | undefined> {
    const session = this.app.config.get<unknown>('session', undefined)
    const resolved = (await configProvider.resolve(this.app, session)) ?? session
    return (resolved as { cookieName?: string } | undefined)?.cookieName
  }

  /** `config/account_kit.ts` exports a lazy config provider, so resolve it for verification mode. */
  async #readEmailVerificationConfig(): Promise<
    Pick<ResolvedConfig, 'emailVerification'> | undefined
  > {
    const accountKit = this.app.config.get<unknown>('account_kit', undefined)
    const resolved = (await configProvider.resolve(this.app, accountKit)) ?? accountKit
    const mode = (resolved as { emailVerification?: { completionMode?: unknown } } | undefined)
      ?.emailVerification?.completionMode
    return typeof mode === 'string' &&
      (emailVerificationCompletionModes as readonly string[]).includes(mode)
      ? {
          emailVerification: {
            completionMode: mode as ResolvedConfig['emailVerification']['completionMode'],
          },
        }
      : undefined
  }
}
