import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from '@japa/runner'
import { ListLoader, type Kernel } from '@adonisjs/core/ace'
import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import { IgnitorFactory } from '@adonisjs/core/factories'
import { pathToFileURL } from 'node:url'
import { stripVTControlCharacters } from 'node:util'
import SetupAccountKit from '../commands/setup.ts'
import RetirementImpact from '../commands/retirement_impact.ts'
import { buildDefaultSetupChoices } from '../src/setup/defaults.ts'
import { generateAccountConfigSource } from '../src/setup/generated_sources.ts'
import { inspectSetup } from '../src/setup/inspect.ts'
import { collectSetupChoices } from '../src/setup/prompts.ts'
import type { SetupChoices, SetupPlan } from '../src/setup/types.ts'
import { retirementIgnitor } from './helpers/retirement_ignitor.ts'
import { fixture, registerSetupTeardown } from './helpers/setup_project_fixture.ts'
import { aceKernel } from './helpers/ace_kernel.ts'
import { useTestApp } from './helpers/app.ts'
import { insertUser, makeService } from './helpers/fakes.ts'
import { AccountKit } from '../src/account_kit.ts'

/** Capture the actual Ace outcome, the stdout report and stderr warnings before restoring the exit code. */
async function runSetup(ignitor: ReturnType<typeof retirementIgnitor>, argv: string[]) {
  let kernel: Kernel | undefined
  const infos: string[] = []
  const warnings: string[] = []
  const previousExitCode = process.exitCode
  try {
    process.exitCode = undefined
    await ignitor
      .ace()
      .configure(async (app) => {
        kernel = await app.container.make('ace')
        // The report is the only stdout line; warnings go to stderr.
        kernel.ui.logger.log = (message) => {
          infos.push(message)
        }
        kernel.ui.logger.logError = (message) => {
          const plain = stripVTControlCharacters(message)
          if (plain.startsWith('[ warn ] ')) warnings.push(plain.slice('[ warn ] '.length))
        }
      })
      .handle(['account-kit:setup', ...argv])
    const command = kernel?.getMainCommand()
    return {
      exitCode: process.exitCode,
      commandExitCode: command?.exitCode,
      error: command?.error,
      reports: infos
        .filter((message) => message.startsWith('{'))
        .map(
          (message) =>
            JSON.parse(message) as Pick<
              SetupPlan,
              | 'readiness'
              | 'diagnostics'
              | 'retirementImpact'
              | 'endpointLocations'
              | 'pillars'
              | 'preview'
            >
        ),
      warnings,
    }
  } finally {
    process.exitCode = previousExitCode
  }
}

test.group('setup Ace command', (group) => {
  registerSetupTeardown(group)

  test('noninteractive Ace preview and apply use the same choices without prompting', async ({
    assert,
  }) => {
    const { root, choices } = await fixture()
    const input = join(root, 'choices.json')
    await writeFile(input, `${JSON.stringify(choices)}\n`)
    const ignitor = new IgnitorFactory()
      .withCoreProviders()
      .withCoreConfig()
      .merge({
        rcFileContents: {
          providers: [],
          commands: [async () => new ListLoader([SetupAccountKit])],
        },
      })
      .create(pathToFileURL(`${root}/`))
    await ignitor.ace().handle(['account-kit:setup', `--input=${input}`])
    assert.notInclude(await readdir(join(root, 'config')), 'account_kit_setup.json')
    await ignitor.ace().handle(['account-kit:setup', `--input=${input}`, '--apply'])
    const config = await readFile(join(root, 'config/account_kit.ts'), 'utf8')
    assert.match(config, /"rejectCommon":\s*true/)
    assert.match(config, /"rejectAccountEmail":\s*true/)
    assert.deepEqual(
      JSON.parse(await readFile(join(root, 'config/account_kit_setup.json'), 'utf8')),
      choices
    )
  })

  test('applies migrations into the --migration-directory named for a dynamic Lucid path', async ({
    assert,
  }) => {
    const { root, choices } = await fixture()
    const input = join(root, 'choices.json')
    await writeFile(input, `${JSON.stringify(choices)}\n`)
    await writeFile(
      join(root, 'config/database.ts'),
      "import { defineConfig } from '@adonisjs/lucid'\nconst paths = ['database/custom']\nexport default defineConfig({ connection: 'sqlite', connections: { sqlite: { client: 'better-sqlite3', migrations: { paths } } } })"
    )
    const ignitor = new IgnitorFactory()
      .withCoreProviders()
      .withCoreConfig()
      .merge({
        rcFileContents: {
          providers: [],
          commands: [async () => new ListLoader([SetupAccountKit])],
        },
      })
      .create(pathToFileURL(`${root}/`))
    const result = await runSetup(ignitor, [
      `--input=${input}`,
      '--apply',
      '--migration-directory=database/custom',
    ])
    assert.equal(result.commandExitCode, 0)
    const written = await readdir(join(root, 'database/custom'))
    assert.isTrue(
      written.some((name) => name.endsWith('_account_kit_create_password_reset_tokens.ts'))
    )
  })

  test('interactive Ace reconfiguration seeds prompts from saved choices', async ({ assert }) => {
    const { root, choices } = await fixture()
    const saved = structuredClone(choices)
    saved.user.table = 'account_members'
    saved.user.idType = 'uuid'
    saved.authentication = {
      strategy: 'access_tokens',
      guard: 'api',
      applicationRouteRevocation: true,
      token: { revocation: true, lifetime: '30d', abilities: ['account:read'] },
    }
    saved.mail.delivery = 'durable'
    saved.mail.destinations.passwordReset = 'members/recover'
    saved.policy.password.minLength = 14
    await writeFile(join(root, 'config/account_kit_setup.json'), `${JSON.stringify(saved)}\n`)

    let receivedSeed: SetupChoices | undefined
    let promptedChoices: SetupChoices | undefined
    class ScriptedSetup extends SetupAccountKit {
      override async interactiveChoices(
        _askOverride?: (question: string) => Promise<string>,
        initialChoices?: SetupChoices
      ) {
        receivedSeed = initialChoices
        promptedChoices = await collectSetupChoices(
          async (question) => (question.startsWith('New-password minimum length') ? '16' : ''),
          () => {},
          initialChoices
        )
        return promptedChoices
      }
    }
    const ignitor = new IgnitorFactory()
      .withCoreProviders()
      .withCoreConfig()
      .merge({
        rcFileContents: {
          providers: [],
          commands: [async () => new ListLoader([ScriptedSetup])],
        },
      })
      .create(pathToFileURL(`${root}/`))

    const previousExitCode = process.exitCode
    try {
      await ignitor.ace().handle(['account-kit:setup'])
    } finally {
      process.exitCode = previousExitCode
    }

    assert.deepEqual(receivedSeed, saved)
    assert.equal(promptedChoices?.policy.password.minLength, 16)
    assert.equal(promptedChoices?.user.table, 'account_members')
    assert.equal(promptedChoices?.user.idType, 'uuid')
    assert.equal(promptedChoices?.authentication?.strategy, 'access_tokens')
    assert.equal(promptedChoices?.authentication?.token?.lifetime, '30d')
    assert.equal(promptedChoices?.mail.delivery, 'durable')
    assert.equal(promptedChoices?.mail.destinations.passwordReset, 'members/recover')
    assert.deepEqual(
      JSON.parse(await readFile(join(root, 'config/account_kit_setup.json'), 'utf8')),
      saved
    )
  })

  test('interactive Ace seeds prompts from the choices an interrupted apply was writing', async ({
    assert,
  }) => {
    const { root, choices } = await fixture()
    await writeFile(join(root, 'config/account_kit_setup.json'), `${JSON.stringify(choices)}\n`)
    const pending = structuredClone(choices)
    pending.policy.password.minLength = 12
    await writeFile(
      join(root, 'config/account_kit_setup.pending.json'),
      `${JSON.stringify(pending)}\n`
    )
    let receivedSeed: SetupChoices | undefined
    class ScriptedSetup extends SetupAccountKit {
      override async interactiveChoices(
        _askOverride?: (question: string) => Promise<string>,
        initialChoices?: SetupChoices
      ) {
        receivedSeed = initialChoices
        return collectSetupChoices(
          async () => '',
          () => {},
          initialChoices
        )
      }
    }
    const ignitor = new IgnitorFactory()
      .withCoreProviders()
      .withCoreConfig()
      .merge({
        rcFileContents: { providers: [], commands: [async () => new ListLoader([ScriptedSetup])] },
      })
      .create(pathToFileURL(`${root}/`))
    const previousExitCode = process.exitCode
    try {
      await ignitor.ace().handle(['account-kit:setup'])
    } finally {
      process.exitCode = previousExitCode
    }
    assert.deepEqual(receivedSeed, pending)
  })

  test('--check reads saved choices without prompting or writing', async ({ assert }) => {
    const { root, choices } = await fixture()
    choices.routePrefix = '/saved-account'
    await writeFile(join(root, 'config/account_kit_setup.json'), `${JSON.stringify(choices)}\n`)
    const before = await inspectSetup(root)
    let prompted = false
    class NoPromptSetup extends SetupAccountKit {
      override async interactiveChoices(): Promise<never> {
        prompted = true
        throw new Error('--check must not start the interactive wizard')
      }
    }
    const impact = {
      inspectedAccounts: 0,
      affectedAccounts: 0,
      checkedAt: '2026-11-04T00:00:00.000Z',
      currentPasswordLogin: true,
      currentProviders: [],
    }
    const inventoryInputs: unknown[] = []
    const ignitor = retirementIgnitor(
      root,
      async (input) => {
        inventoryInputs.push(input)
        return impact
      },
      NoPromptSetup
    )
    const outcome = await runSetup(ignitor, ['--check'])
    assert.equal(outcome.exitCode, 0)
    assert.equal(outcome.commandExitCode, 0)
    assert.isUndefined(outcome.error)
    assert.lengthOf(outcome.reports, 1)
    assert.deepEqual(inventoryInputs, [
      { passwordLogin: true, magicLinkLogin: false, providers: [], onlyWhenRetiring: true },
    ])
    const report = outcome.reports[0]
    assert.isTrue(report.preview)
    assert.isTrue(report.readiness.configurationValid, JSON.stringify(report.diagnostics))
    assert.deepEqual(report.retirementImpact, impact)
    assert.isNotEmpty(report.endpointLocations)
    assert.isTrue(
      report.endpointLocations.every(({ path }) => path.startsWith(choices.routePrefix))
    )
    assert.equal(report.pillars.features, '1 services; 1 managed groups')

    assert.isFalse(prompted)
    const after = await inspectSetup(root)
    assert.deepEqual(after.files, before.files)
    assert.deepEqual(after.migrationNames, before.migrationNames)
    assert.deepEqual(
      JSON.parse(await readFile(join(root, 'config/account_kit_setup.json'), 'utf8')),
      choices
    )
  })

  test('--check rejects conflicting flags before it reads choices or runs inventory')
    .with([
      { flag: '--apply', name: '--apply' },
      { flag: '--input=missing.json', name: '--input' },
    ])
    .run(async ({ assert }, { flag, name }) => {
      const { root } = await fixture()
      const ignitor = retirementIgnitor(root, async () => {
        throw new Error('unexpected retirement inventory')
      })
      const outcome = await runSetup(ignitor, ['--check', flag])
      assert.instanceOf(outcome.error, InvalidArgumentsException)
      assert.include((outcome.error as Error).message, `--check cannot be combined with ${name}`)
      assert.equal(outcome.exitCode, 1)
      assert.isEmpty(outcome.reports)
    })

  test('Ace rejects an input file with incomplete token choices before writing', async ({
    assert,
  }) => {
    const { choices, root } = await fixture()
    const input = join(root, 'choices.json')
    await writeFile(
      input,
      JSON.stringify({
        ...choices,
        authentication: {
          strategy: 'access_tokens',
          guard: 'api',
          applicationRouteRevocation: true,
          token: { lifetime: '7d' },
        },
      })
    )
    const ignitor = retirementIgnitor(root, async () => {
      throw new Error('unexpected retirement inventory')
    })
    const outcome = await runSetup(ignitor, [`--input=${input}`, '--apply'])
    assert.instanceOf(outcome.error, InvalidArgumentsException)
    assert.include(
      (outcome.error as Error).message,
      'authentication.token.revocation, authentication.token.abilities'
    )
    assert.isEmpty(outcome.reports)
    assert.notInclude(await readdir(join(root, 'config')), 'account_kit_setup.json')
  })

  test('Ace reports invalid historical user fields through the plan', async ({ assert }) => {
    const { choices, root } = await fixture()
    const input = join(root, 'choices.json')
    await writeFile(
      input,
      JSON.stringify({
        ...choices,
        user: { ...choices.user, connection: 'external', emailColumn: 'login_email' },
      })
    )
    const ignitor = retirementIgnitor(root, async () => {
      throw new Error('unexpected retirement inventory')
    })
    const outcome = await runSetup(ignitor, [`--input=${input}`, '--apply'])
    assert.equal(outcome.exitCode, 1)
    assert.isUndefined(outcome.error)
    assert.lengthOf(outcome.reports, 1)
    assert.includeMembers(
      outcome.reports[0].diagnostics.map(({ field }) => field),
      ['user', 'user.connection']
    )
    assert.notInclude(await readdir(join(root, 'config')), 'account_kit_setup.json')
  })

  test('--check reports malformed saved JSON as a file-specific argument error', async ({
    assert,
  }) => {
    const { root } = await fixture()
    await writeFile(join(root, 'config/account_kit_setup.json'), '{ broken')
    const ignitor = retirementIgnitor(root, async () => {
      throw new Error('unexpected retirement inventory')
    })
    const result = await runSetup(ignitor, ['--check'])
    assert.instanceOf(result.error, InvalidArgumentsException)
    assert.include((result.error as Error).message, 'config/account_kit_setup.json')
    assert.isEmpty(result.reports)
  })

  test('explicit input choices take precedence over saved choices without prompting', async ({
    assert,
  }) => {
    const { root, choices } = await fixture()
    const saved = structuredClone(choices)
    saved.policy.password.minLength = 14
    await writeFile(join(root, 'config/account_kit_setup.json'), `${JSON.stringify(saved)}\n`)
    const input = join(root, 'reconfigure.json')
    choices.policy.password.minLength = 12
    await writeFile(input, `${JSON.stringify(choices)}\n`)

    const ignitor = retirementIgnitor(root, async () => ({
      inspectedAccounts: 0,
      affectedAccounts: 0,
      checkedAt: new Date().toISOString(),
      currentPasswordLogin: true,
      currentProviders: [],
    }))

    const previousExitCode = process.exitCode
    try {
      await ignitor.ace().handle(['account-kit:setup', `--input=${input}`, '--apply'])
    } finally {
      process.exitCode = previousExitCode
    }

    assert.deepEqual(
      JSON.parse(await readFile(join(root, 'config/account_kit_setup.json'), 'utf8')),
      choices
    )
  })

  test('malformed saved choices fall back to defaults for interactive setup', async ({
    assert,
  }) => {
    const { root, choices } = await fixture()
    await writeFile(join(root, 'config/account_kit_setup.json'), '{ malformed json')
    let receivedSeed: SetupChoices | undefined
    let promptedChoices: SetupChoices | undefined
    class ScriptedSetup extends SetupAccountKit {
      override async interactiveChoices(
        _askOverride?: (question: string) => Promise<string>,
        initialChoices?: SetupChoices
      ) {
        receivedSeed = initialChoices
        promptedChoices = await collectSetupChoices(
          async () => '',
          () => {},
          initialChoices
        )
        return promptedChoices
      }
    }
    const ignitor = retirementIgnitor(
      root,
      async () => ({
        inspectedAccounts: 0,
        affectedAccounts: 0,
        checkedAt: '2026-11-04T00:00:00.000Z',
        currentPasswordLogin: true,
        currentProviders: [],
      }),
      ScriptedSetup
    )

    const previousExitCode = process.exitCode
    try {
      await ignitor.ace().handle(['account-kit:setup'])
    } finally {
      process.exitCode = previousExitCode
    }

    assert.isUndefined(receivedSeed)
    assert.deepEqual(promptedChoices, buildDefaultSetupChoices())

    const input = join(root, 'recovered.json')
    await writeFile(input, `${JSON.stringify(choices)}\n`)
    try {
      await ignitor.ace().handle(['account-kit:setup', `--input=${input}`, '--apply'])
    } finally {
      process.exitCode = previousExitCode
    }
    assert.deepEqual(
      JSON.parse(await readFile(join(root, 'config/account_kit_setup.json'), 'utf8')),
      choices
    )
  })

  test('Ace reconfiguration obtains its retirement count before writing and fails closed on affected accounts', async ({
    assert,
  }) => {
    const { root, choices } = await fixture()
    const oldChoices = structuredClone(choices)
    oldChoices.features.push('authentication')
    await writeFile(join(root, 'config/account_kit_setup.json'), `${JSON.stringify(oldChoices)}\n`)
    choices.authentication = null
    choices.managed = []
    const input = join(root, 'retire.json')
    await writeFile(input, `${JSON.stringify(choices)}\n`)
    const impact = {
      inspectedAccounts: 2,
      affectedAccounts: 1,
      checkedAt: '2026-11-04T00:00:00.000Z',
    }
    const inventoryInputs: unknown[] = []
    const ignitor = retirementIgnitor(root, async (value) => {
      inventoryInputs.push(value)
      return impact
    })
    const outcome = await runSetup(ignitor, [
      `--input=${input}`,
      '--apply',
      '--retirement-maintenance-window',
    ])
    assert.deepEqual(inventoryInputs, [
      { passwordLogin: false, magicLinkLogin: false, providers: [], onlyWhenRetiring: true },
    ])
    assert.equal(outcome.exitCode, 1)
    assert.equal(outcome.commandExitCode, 1)
    assert.isUndefined(outcome.error)
    assert.lengthOf(outcome.reports, 1)
    assert.deepEqual(outcome.reports[0].retirementImpact, impact)
    assert.includeDeepMembers(outcome.reports[0].diagnostics, [
      {
        field: 'authentication.retirement',
        severity: 'error',
        message:
          '1 of 2 accounts would lose their last usable login; complete an owner-managed credential migration before retrying',
      },
    ])
    assert.deepEqual(
      JSON.parse(await readFile(join(root, 'config/account_kit_setup.json'), 'utf8')),
      oldChoices
    )
    assert.notInclude(await readdir(join(root, 'config')), 'account_kit.ts')
  })

  test('Ace retirement fails closed when its read-only inventory cannot query', async ({
    assert,
  }) => {
    const { root, choices } = await fixture()
    await writeFile(join(root, 'config/account_kit_setup.json'), `${JSON.stringify(choices)}\n`)
    choices.authentication = null
    choices.managed = []
    const input = join(root, 'retire.json')
    await writeFile(input, `${JSON.stringify(choices)}\n`)
    const inventoryInputs: unknown[] = []
    const queryError = new Error('database unavailable')
    const ignitor = retirementIgnitor(root, async (value) => {
      inventoryInputs.push(value)
      throw queryError
    })
    const outcome = await runSetup(ignitor, [
      `--input=${input}`,
      '--apply',
      '--retirement-maintenance-window',
    ])
    assert.deepEqual(inventoryInputs, [
      { passwordLogin: false, magicLinkLogin: false, providers: [], onlyWhenRetiring: true },
    ])
    assert.equal(outcome.exitCode, 1)
    assert.equal(outcome.commandExitCode, 1)
    assert.isUndefined(outcome.error)
    assert.lengthOf(outcome.reports, 1)
    assert.isNull(outcome.reports[0].retirementImpact)
    assert.include(
      outcome.warnings,
      'Read-only account inventory could not complete; verify Account Kit configuration and database access'
    )
    assert.deepEqual(
      outcome.reports[0].diagnostics.filter(
        ({ field, severity }) => field.endsWith('.retirement') && severity === 'error'
      ),
      [
        {
          field: 'authentication.retirement',
          severity: 'error',
          message:
            'Booted login-method inventory is unavailable; verify Account Kit configuration and database access before reconfiguration',
        },
      ]
    )
    assert.notInclude(await readdir(join(root, 'config')), 'account_kit.ts')
    const state = await inspectSetup(root)
    assert.isNotNull(state.existingChoices?.authentication)
  })

  test('Ace explains a retirement inventory command excluded by defineCommands', async ({
    assert,
  }) => {
    const { root, choices } = await fixture()
    await writeFile(join(root, 'config/account_kit_setup.json'), `${JSON.stringify(choices)}\n`)
    choices.authentication = null
    choices.managed = []
    const input = join(root, 'retire.json')
    await writeFile(input, `${JSON.stringify(choices)}\n`)
    const ignitor = new IgnitorFactory()
      .withCoreProviders()
      .withCoreConfig()
      .merge({ rcFileContents: { commands: [async () => new ListLoader([SetupAccountKit])] } })
      .create(pathToFileURL(`${root}/`))
    const outcome = await runSetup(ignitor, [`--input=${input}`, '--apply'])
    assert.equal(outcome.exitCode, 1)
    assert.isNull(outcome.reports[0].retirementImpact)
    assert.include(
      outcome.warnings,
      'account-kit:retirement-impact is excluded by defineCommands; setup needs it to check login retirement'
    )
    assert.notInclude(await readdir(join(root, 'config')), 'account_kit.ts')
  })

  test('Ace points a retirement inventory that cannot start at the boot error', async ({
    assert,
  }) => {
    const { root, choices } = await fixture()
    await writeFile(join(root, 'config/account_kit_setup.json'), `${JSON.stringify(choices)}\n`)
    choices.authentication = null
    choices.managed = []
    const input = join(root, 'retire.json')
    await writeFile(input, `${JSON.stringify(choices)}\n`)
    const failingBoot = async () => ({
      default: class {
        boot() {
          throw new Error('Missing environment variable "DB_HOST"')
        }
      },
    })
    const ignitor = new IgnitorFactory()
      .withCoreProviders()
      .withCoreConfig()
      .merge({
        rcFileContents: {
          providers: [failingBoot],
          commands: [async () => new ListLoader([SetupAccountKit, RetirementImpact])],
        },
      })
      .create(pathToFileURL(`${root}/`))
    const outcome = await runSetup(ignitor, [`--input=${input}`, '--apply'])
    assert.equal(outcome.exitCode, 1)
    assert.isNull(outcome.reports[0].retirementImpact)
    assert.include(
      outcome.warnings,
      'Read-only account inventory could not start; the application may have failed to boot. Run any booting ace command to see the cause, commonly a missing required environment variable. Login retirement remains blocked'
    )
    assert.notInclude(await readdir(join(root, 'config')), 'account_kit.ts')
  })

  test('Ace checks live password and social retirement when saved choices are missing or invalid')
    .with([{ saved: undefined }, { saved: '{ malformed json' }])
    .run(async ({ assert }, { saved }) => {
      const { root, choices } = await fixture()
      choices.authentication = null
      choices.managed = []
      const input = join(root, 'retire.json')
      await writeFile(input, `${JSON.stringify(choices)}\n`)
      const config = generateAccountConfigSource(choices)
      await writeFile(join(root, 'config/account_kit.ts'), config)
      if (saved !== undefined) await writeFile(join(root, 'config/account_kit_setup.json'), saved)
      const calls: unknown[] = []
      const impact: NonNullable<SetupPlan['retirementImpact']> = {
        inspectedAccounts: 2,
        affectedAccounts: 1,
        checkedAt: '2026-11-04T00:00:00.000Z',
        currentPasswordLogin: true,
        currentProviders: ['google'],
      }
      const ignitor = retirementIgnitor(root, async (value) => {
        calls.push(value)
        return impact
      })
      const outcome = await runSetup(ignitor, [
        `--input=${input}`,
        '--apply',
        '--retirement-maintenance-window',
      ])
      assert.deepEqual(calls, [
        { passwordLogin: false, magicLinkLogin: false, providers: [], onlyWhenRetiring: true },
      ])
      assert.equal(outcome.exitCode, 1)
      assert.lengthOf(outcome.reports, 1)
      assert.deepEqual(outcome.reports[0].retirementImpact, impact)
      assert.deepEqual(
        outcome.reports[0].diagnostics
          .filter(({ severity }) => severity === 'error')
          .map(({ field }) => field),
        ['authentication.retirement', 'social.retirement']
      )
      assert.equal(await readFile(join(root, 'config/account_kit.ts'), 'utf8'), config)
      if (saved === undefined) {
        assert.notInclude(await readdir(join(root, 'config')), 'account_kit_setup.json')
      } else {
        assert.equal(await readFile(join(root, 'config/account_kit_setup.json'), 'utf8'), saved)
      }
    })

  test('Ace blocks an installed project without saved choices when inventory is unavailable', async ({
    assert,
  }) => {
    const { root, choices } = await fixture()
    const input = join(root, 'reconfigure.json')
    await writeFile(input, `${JSON.stringify(choices)}\n`)
    await writeFile(join(root, 'config/account_kit.ts'), generateAccountConfigSource(choices))
    const ignitor = retirementIgnitor(root, async () => {
      throw new Error('database unavailable')
    })
    const outcome = await runSetup(ignitor, [`--input=${input}`, '--apply'])
    assert.equal(outcome.exitCode, 1)
    assert.isNull(outcome.reports[0].retirementImpact)
    assert.include(
      outcome.warnings,
      'Read-only account inventory could not complete; verify Account Kit configuration and database access'
    )
    assert.deepEqual(
      outcome.reports[0].diagnostics
        .filter(({ severity }) => severity === 'error')
        .map(({ field }) => field),
      ['authentication.retirement']
    )
    assert.notInclude(await readdir(join(root, 'config')), 'account_kit_setup.json')
  })

  test('Ace retirement applies after a zero-impact inventory in a maintenance window', async ({
    assert,
  }) => {
    const { root, choices } = await fixture()
    await writeFile(join(root, 'config/account_kit_setup.json'), `${JSON.stringify(choices)}\n`)
    choices.authentication = null
    choices.managed = []
    const input = join(root, 'retire.json')
    await writeFile(input, `${JSON.stringify(choices)}\n`)
    const ignitor = retirementIgnitor(root, async () => ({
      inspectedAccounts: 2,
      affectedAccounts: 0,
      checkedAt: new Date().toISOString(),
    }))
    await ignitor
      .ace()
      .handle([
        'account-kit:setup',
        `--input=${input}`,
        '--apply',
        '--retirement-maintenance-window',
      ])
    const state = await inspectSetup(root)
    assert.isNull(state.existingChoices?.authentication)
    assert.include(await readdir(join(root, 'config')), 'account_kit.ts')
  })

  test('Ace inventory sees runtime provider drift before writing unchanged social choices', async ({
    assert,
  }) => {
    const { root, choices } = await fixture()
    choices.features.push('socialAuthentication')
    choices.social = {
      status: 'enabled',
      providers: ['google'],
      callbackOriginEnv: 'APP_URL',
      callbackPath: '/account/auth/oauth/{provider}/callback',
      credentials: {
        google: { clientIdEnv: 'GOOGLE_CLIENT_ID', clientSecretEnv: 'GOOGLE_CLIENT_SECRET' },
      },
    }
    await writeFile(join(root, 'config/account_kit_setup.json'), `${JSON.stringify(choices)}\n`)
    const input = join(root, 'same-social.json')
    await writeFile(input, `${JSON.stringify(choices)}\n`)
    let proposed: unknown
    const ignitor = retirementIgnitor(root, async (value) => {
      proposed = value
      return {
        inspectedAccounts: 2,
        affectedAccounts: 1,
        checkedAt: new Date().toISOString(),
        currentProviders: ['google', 'github'],
        currentPasswordLogin: true,
      }
    })
    const previousExitCode = process.exitCode
    try {
      await ignitor.ace().handle(['account-kit:setup', `--input=${input}`, '--apply'])
    } finally {
      process.exitCode = previousExitCode
    }
    assert.deepEqual(proposed, {
      passwordLogin: true,
      magicLinkLogin: false,
      providers: ['google'],
      onlyWhenRetiring: true,
    })
    assert.notInclude(await readdir(join(root, 'config')), 'account_kit.ts')
  })

  test('Ace passes an explicit empty remaining-provider set when retiring all social providers', async ({
    assert,
  }) => {
    const { root, choices } = await fixture()
    const oldChoices = structuredClone(choices)
    oldChoices.features.push('socialAuthentication')
    oldChoices.social = {
      status: 'enabled',
      providers: ['google', 'github'],
      callbackOriginEnv: 'APP_URL',
      callbackPath: '/account/auth/oauth/{provider}/callback',
      credentials: {
        google: { clientIdEnv: 'GOOGLE_CLIENT_ID', clientSecretEnv: 'GOOGLE_CLIENT_SECRET' },
        github: { clientIdEnv: 'GITHUB_CLIENT_ID', clientSecretEnv: 'GITHUB_CLIENT_SECRET' },
      },
    }
    await writeFile(join(root, 'config/account_kit_setup.json'), `${JSON.stringify(oldChoices)}\n`)
    const input = join(root, 'retire-social.json')
    await writeFile(input, `${JSON.stringify(choices)}\n`)
    let proposed: unknown
    const ignitor = retirementIgnitor(root, async (value) => {
      proposed = value
      return {
        inspectedAccounts: 1,
        affectedAccounts: 1,
        checkedAt: new Date().toISOString(),
        currentProviders: ['google', 'github'],
        currentPasswordLogin: true,
      }
    })
    const previousExitCode = process.exitCode
    try {
      await ignitor.ace().handle(['account-kit:setup', `--input=${input}`, '--apply'])
    } finally {
      process.exitCode = previousExitCode
    }
    assert.deepEqual(proposed, {
      passwordLogin: true,
      magicLinkLogin: false,
      providers: [],
      onlyWhenRetiring: true,
    })
    const state = await inspectSetup(root)
    assert.deepEqual(state.existingChoices, oldChoices)
  })

  if (process.env.TEST_BUILT_SETUP === '1') {
    test('built Ace command previews and applies packaged migration templates', async ({
      assert,
    }) => {
      const builtPath = '../build/commands/setup.js'
      const { default: BuiltSetup } = (await import(builtPath)) as {
        default: typeof SetupAccountKit
      }
      const { root, choices } = await fixture()
      const input = join(root, 'choices.json')
      await writeFile(input, JSON.stringify(choices))
      const ignitor = new IgnitorFactory()
        .withCoreProviders()
        .withCoreConfig()
        .merge({
          rcFileContents: { providers: [], commands: [async () => new ListLoader([BuiltSetup])] },
        })
        .create(pathToFileURL(`${root}/`))
      await ignitor.ace().handle(['account-kit:setup', `--input=${input}`])
      await ignitor.ace().handle(['account-kit:setup', `--input=${input}`, '--apply'])
      const migrations = await readdir(join(root, 'database/migrations'))
      assert.isAbove(migrations.filter((name) => name.includes('_account_kit_')).length, 0)
      assert.deepEqual(
        JSON.parse(await readFile(join(root, 'config/account_kit_setup.json'), 'utf8')),
        choices
      )
    })
  }
})

test.group('setup Ace magic-link retirement', (group) => {
  const kit = useTestApp(group)
  registerSetupTeardown(group)

  test('magic-link-only retirement with password kept counts an active passwordless account and blocks setup', async ({
    assert,
  }) => {
    await insertUser(kit, { email: 'password@example.test' })
    await insertUser(kit, { email: 'magic@example.test', password: null })
    const { account } = makeService(kit, {
      authentication: { strategy: 'session', guard: 'web' },
      enabled: ['magicLinkLogin'],
    })

    const { root, choices } = await fixture()
    const saved = structuredClone(choices)
    saved.features.push('magicLinkLogin')
    saved.mail.destinations.magicLink = 'account/magic-link'
    await writeFile(join(root, 'config/account_kit_setup.json'), `${JSON.stringify(saved)}\n`)

    const input = join(root, 'retire-magic-link.json')
    await writeFile(input, `${JSON.stringify(choices)}\n`)

    const calls: unknown[] = []
    const ignitor = retirementIgnitor(root, async (value) => {
      calls.push(value)
      return account.authentication.retirementImpact(value!)
    })

    const outcome = await runSetup(ignitor, [
      `--input=${input}`,
      '--apply',
      '--retirement-maintenance-window',
    ])

    assert.deepEqual(calls, [
      { passwordLogin: true, magicLinkLogin: false, providers: [], onlyWhenRetiring: true },
    ])
    assert.equal(outcome.exitCode, 1)
    assert.equal(outcome.commandExitCode, 1)
    assert.isUndefined(outcome.error)
    assert.lengthOf(outcome.reports, 1)
    assert.equal(outcome.reports[0].retirementImpact?.inspectedAccounts, 2)
    assert.equal(outcome.reports[0].retirementImpact?.affectedAccounts, 1)
    assert.equal(outcome.reports[0].retirementImpact?.currentPasswordLogin, true)
    assert.equal(outcome.reports[0].retirementImpact?.currentMagicLinkLogin, true)
    assert.includeDeepMembers(outcome.reports[0].diagnostics, [
      {
        field: 'magicLinkLogin.retirement',
        severity: 'error',
        message:
          '1 of 2 accounts would lose their last usable login; complete an owner-managed credential migration before retrying',
      },
    ])
    assert.deepEqual(
      JSON.parse(await readFile(join(root, 'config/account_kit_setup.json'), 'utf8')),
      saved
    )
    assert.notInclude(await readdir(join(root, 'config')), 'account_kit.ts')
  })

  test('magic-link-only retirement with zero affected accounts requires a maintenance window and applies inside one', async ({
    assert,
  }) => {
    await insertUser(kit, { email: 'password@example.test' })
    const { account } = makeService(kit, {
      authentication: { strategy: 'session', guard: 'web' },
      enabled: ['magicLinkLogin'],
    })

    const { root, choices } = await fixture()
    const saved = structuredClone(choices)
    saved.features.push('magicLinkLogin')
    saved.mail.destinations.magicLink = 'account/magic-link'
    await writeFile(join(root, 'config/account_kit_setup.json'), `${JSON.stringify(saved)}\n`)

    const input = join(root, 'retire-magic-link-zero.json')
    await writeFile(input, `${JSON.stringify(choices)}\n`)

    const ignitor = retirementIgnitor(root, async (value) =>
      account.authentication.retirementImpact(value!)
    )

    const withoutWindow = await runSetup(ignitor, [`--input=${input}`, '--apply'])
    assert.equal(withoutWindow.exitCode, 1)
    assert.includeDeepMembers(withoutWindow.reports[0].diagnostics, [
      {
        field: 'magicLinkLogin.retirement',
        severity: 'error',
        message:
          'Zero affected accounts were found, but retirement requires --retirement-maintenance-window to prevent concurrent credential changes',
      },
    ])
    assert.notInclude(await readdir(join(root, 'config')), 'account_kit.ts')

    const withWindow = await runSetup(ignitor, [
      `--input=${input}`,
      '--apply',
      '--retirement-maintenance-window',
    ])
    assert.equal(withWindow.exitCode, 0)
    assert.notInclude(
      withWindow.reports[0].diagnostics.map(({ field }) => field),
      'magicLinkLogin.retirement'
    )
    assert.include(await readdir(join(root, 'config')), 'account_kit.ts')
    assert.deepEqual(
      JSON.parse(await readFile(join(root, 'config/account_kit_setup.json'), 'utf8')),
      choices
    )
  })

  test('retirement-impact CLI treats --keep-magic-link-login as tri-state and keeps omitted behavior unchanged', async ({
    assert,
  }) => {
    await insertUser(kit, { email: 'password@example.test' })
    await insertUser(kit, { email: 'magic@example.test', password: null })
    const { account } = makeService(kit, {
      authentication: { strategy: 'session', guard: 'web' },
      enabled: ['magicLinkLogin'],
    })
    const calls: unknown[] = []
    const retirementImpact = account.authentication.retirementImpact.bind(account.authentication)
    kit.app.container.bindValue(AccountKit, {
      authentication: {
        retirementImpact: async (input: Parameters<typeof retirementImpact>[0]) => {
          calls.push(input)
          return retirementImpact(input)
        },
      },
    } as unknown as AccountKit)

    const { kernel } = aceKernel(kit, [RetirementImpact])

    const omitted = await kernel.exec<typeof RetirementImpact>('account-kit:retirement-impact', [
      '--quiet',
      '--keep-password-login',
    ])
    assert.isNull(omitted.failure)
    assert.equal(omitted.impact?.inspectedAccounts, 2)
    assert.equal(omitted.impact?.affectedAccounts, 0)
    assert.notProperty(calls[0] as object, 'magicLinkLogin')

    const retireMagicLink = await kernel.exec<typeof RetirementImpact>(
      'account-kit:retirement-impact',
      ['--quiet', '--keep-password-login', '--no-keep-magic-link-login']
    )
    assert.isNull(retireMagicLink.failure)
    assert.equal(retireMagicLink.impact?.inspectedAccounts, 2)
    assert.equal(retireMagicLink.impact?.affectedAccounts, 1)
    assert.equal((calls[1] as { magicLinkLogin?: boolean }).magicLinkLogin, false)

    const keepMagicLinkOnly = await kernel.exec<typeof RetirementImpact>(
      'account-kit:retirement-impact',
      ['--quiet', '--keep-magic-link-login']
    )
    assert.isNull(keepMagicLinkOnly.failure)
    assert.equal(keepMagicLinkOnly.impact?.inspectedAccounts, 2)
    assert.equal(keepMagicLinkOnly.impact?.affectedAccounts, 0)
    assert.equal((calls[2] as { magicLinkLogin?: boolean }).magicLinkLogin, true)
  })
})
