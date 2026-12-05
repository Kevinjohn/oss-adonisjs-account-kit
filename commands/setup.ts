import { savedSetupChoicesPath } from '../src/setup/changes.ts'
import { environmentOverrides } from './environment_overrides.ts'
import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { BaseCommand, errors, flags } from '@adonisjs/core/ace'
import { inspectSetup } from '../src/setup/inspect.ts'
import { planParsedSetup } from '../src/setup/plan.ts'
import { applySetup } from '../src/setup/apply.ts'
import type { SetupChoices, SetupInspection } from '../src/setup/types.ts'
import type { RetirementInventory } from '../src/setup/validate.ts'
import { collectSetupChoices } from '../src/setup/prompts.ts'
import { parseSetupChoices, type ParsedSetupChoices } from '../src/setup/parse.ts'
import type RetirementImpact from './retirement_impact.ts'
import { writeWarning } from './operator_output.ts'

type SetupMode =
  | { kind: 'check' }
  | { kind: 'input'; path: string; apply: boolean }
  | { kind: 'interactive'; apply: boolean }

/** No prompt path is reachable from --input or --check. */
export default class SetupAccountKit extends BaseCommand {
  static commandName = 'account-kit:setup'
  static description = 'Inspect, preview and apply Account Kit onboarding choices'
  static options = { startApp: false }

  @flags.string({ description: 'Path to typed noninteractive JSON choices' })
  declare input?: string

  @flags.boolean({ description: 'Apply the complete conflict-free plan; preview is the default' })
  declare apply: boolean

  @flags.boolean({ description: 'Check persisted configuration without writing' })
  declare check: boolean

  @flags.boolean({ description: 'Check production origin and session prerequisites' })
  declare production: boolean

  @flags.string({
    description:
      'Application-relative Lucid migration directory: a dynamic path or one of several paths',
  })
  declare migrationDirectory?: string

  @flags.boolean({
    description: 'Confirm login retirement runs inside a credential-change maintenance window',
  })
  declare retirementMaintenanceWindow: boolean

  async interactiveChoices(
    askOverride?: (question: string) => Promise<string>,
    initialChoices?: SetupChoices
  ): Promise<SetupChoices> {
    if (!process.stdin.isTTY && !askOverride)
      throw new InvalidArgumentsException(
        'Missing --input: provide a JSON choices file for noninteractive setup'
      )
    const ask = askOverride ?? ((question: string) => this.prompt.ask(question))
    return collectSetupChoices(ask, (message) => this.logger.info(message), initialChoices)
  }

  #mode(): SetupMode {
    if (this.check) {
      if (this.apply) throw new InvalidArgumentsException('--check cannot be combined with --apply')
      if (this.input !== undefined)
        throw new InvalidArgumentsException('--check cannot be combined with --input')
      return { kind: 'check' }
    }
    if (this.input === '') throw new InvalidArgumentsException('--input requires a choices file')
    return this.input === undefined
      ? { kind: 'interactive', apply: this.apply }
      : { kind: 'input', path: this.input, apply: this.apply }
  }

  /** Choices from the saved file (--check), the --input file, or the prompts. */
  async #loadChoices(
    root: string,
    state: SetupInspection,
    mode: SetupMode
  ): Promise<ParsedSetupChoices> {
    switch (mode.kind) {
      case 'check':
        if (!state.existingChoices)
          throw new InvalidArgumentsException(
            state.inspectionErrors?.[savedSetupChoicesPath]?.message ??
              'No config/account_kit_setup.json exists; run setup first'
          )
        return { kind: 'valid', choices: state.existingChoices }
      case 'input':
        return parseSetupChoices(JSON.parse(await readFile(resolve(root, mode.path), 'utf8')))
      case 'interactive':
        // An interrupted apply's target is the only answer its half-written files allow.
        return parseSetupChoices(
          await this.interactiveChoices(
            undefined,
            state.pendingChoices ?? state.existingChoices ?? undefined
          )
        )
    }
  }

  /** Count accounts the choices would retire, through the booted read-only inventory command. */
  async #readRetirementInventory(choices: SetupChoices): Promise<RetirementInventory> {
    const remainingProviders = choices.social.status === 'enabled' ? choices.social.providers : []
    const keepMagicLinkLogin = choices.features.includes('magicLinkLogin')
    try {
      const inventory = await this.kernel.exec<typeof RetirementImpact>(
        'account-kit:retirement-impact',
        [
          '--quiet',
          '--only-when-retiring',
          ...(choices.authentication ? ['--keep-password-login'] : []),
          keepMagicLinkLogin ? '--keep-magic-link-login' : '--no-keep-magic-link-login',
          `--providers=${remainingProviders.length ? remainingProviders.join(',') : 'none'}`,
        ]
      )
      if (inventory.failure || !inventory.impact) {
        writeWarning(
          this,
          'Read-only account inventory could not complete; verify Account Kit configuration and database access'
        )
        return { retirementImpact: null, runtimeInventoryUnavailable: true }
      }
      return { retirementImpact: inventory.impact, runtimeInventoryUnavailable: false }
    } catch (error) {
      writeWarning(
        this,
        error instanceof errors.E_COMMAND_NOT_FOUND
          ? 'account-kit:retirement-impact is excluded by defineCommands; setup needs it to check login retirement'
          : 'Read-only account inventory could not start; the application may have failed to boot. Run any booting ace command to see the cause, commonly a missing required environment variable. Login retirement remains blocked'
      )
      return { retirementImpact: null, runtimeInventoryUnavailable: true }
    }
  }

  @flags.array({ description: 'Explicit setup environment override (NAME=value, repeatable)' })
  declare env?: string[]

  /** @throws {AggregateError} If multiple failures occur before or after publication. */
  async run(): Promise<void> {
    const mode = this.#mode()
    const root = this.app.makePath('')
    const env = environmentOverrides(this.env)
    let invalidSavedChoices = false
    const state = await inspectSetup(root, {
      migrationDirectory: this.migrationDirectory,
      env,
      ...(mode.kind !== 'check'
        ? {
            onInvalidSavedChoices: () => {
              invalidSavedChoices = true
            },
          }
        : {}),
    })
    if (invalidSavedChoices && mode.kind === 'input') {
      writeWarning(
        this,
        'Saved setup choices are invalid; using the explicit --input file. The invalid saved choices cannot provide a comparison baseline.'
      )
    } else if (invalidSavedChoices && mode.kind === 'interactive') {
      writeWarning(
        this,
        'Saved setup choices are invalid; using safe defaults for this interview. Correct or remove config/account_kit_setup.json, or rerun with --input=choices.json to provide valid choices.'
      )
    } else if (
      mode.kind === 'interactive' &&
      state.existingInstallation &&
      !state.existingChoices
    ) {
      writeWarning(
        this,
        'No saved setup choices were found; using starter defaults. Provide a reviewed choices file with --input=choices.json to preserve an earlier configuration.'
      )
    }
    const parsed = await this.#loadChoices(root, state, mode)
    const inventory = state.existingInstallation
      ? await this.#readRetirementInventory(parsed.choices)
      : { retirementImpact: null, runtimeInventoryUnavailable: false }
    const plan = await planParsedSetup(parsed, state, {
      apply: mode.kind !== 'check' && mode.apply,
      production: this.production,
      ...inventory,
      retirementMaintenanceWindow: this.retirementMaintenanceWindow,
      env,
    })
    // The report alone goes to stdout, so `--check | jq` works; everything else goes to stderr.
    this.logger.log(
      JSON.stringify(
        {
          preview: plan.preview,
          pillars: plan.pillars,
          changes: plan.changes.map(({ path, action, reason }) => ({ path, action, reason })),
          differences: plan.differences,
          retirementImpact: plan.retirementImpact,
          endpoints: plan.endpoints,
          endpointLocations: plan.endpointLocations,
          prerequisites: plan.prerequisites,
          diagnostics: plan.diagnostics,
          migrationState: plan.migrationState,
          readiness: plan.readiness,
        },
        null,
        2
      )
    )
    if (mode.kind === 'check') {
      if (!plan.readiness.configurationValid) this.exitCode = 1
      return
    }
    if (plan.diagnostics.some((item) => item.severity === 'error')) {
      this.exitCode = 1
      return
    }
    if (!plan.preview) {
      const written = await applySetup(root, plan)
      this.logger.logError(
        this.logger.prepareInfo(
          `Wrote ${written.length} files. Run migrations separately after review.`
        )
      )
    }
  }
}
