import { migrationNames, buildMigrationTemplateData } from './migration_definitions.ts'
import { orderMigrations } from './migration_order.ts'
import { defaultMigrationDirectory } from './migration_paths.ts'
import type { SetupChoices, SetupFileChange, SetupInspection, SetupPlan } from './types.ts'
import { parseSetupChoices, type ParsedSetupChoices } from './parse.ts'
import { parseSetupSource } from './ts_source.ts'
import { hasEmailFlow, planSelectedManagedRoutes, addSetupDiagnostic, envName } from './shared.ts'
import { collectSetupDiagnostics, type RetirementInventory } from './validate.ts'
import {
  generateEnvironmentTemplate,
  migrationContent,
  requireMigrationTemplatePath,
  addChange,
  recordOwnedChange,
  savedSetupChoicesPath,
} from './changes.ts'
import {
  readRetainedSetupChoices,
  generateAllyConfigSource,
  generateAccountConfigSource,
} from './generated_sources.ts'
import { planManagedFiles } from './plan_managed_files.ts'
import {
  planRouteImport,
  planArrayImports,
  planRouterMiddleware,
  planServerProofMiddleware,
} from './source_edits.ts'
import { planSessionConfigIntegration } from './plan_session_config.ts'
import { planUserModel } from './plan_user_model.ts'
import { planSession } from './plan_session.ts'
import { planMail } from './plan_mail.ts'
import { planDependencies } from './plan_dependencies.ts'
import { planLimiter } from './plan_limiter.ts'
import { planSummary } from './plan_summary.ts'
import { resolveSelectedEnvironmentValue } from './selected_environment.ts'
import { E_ACCOUNT_KIT_INDIRECT_ENVIRONMENT_VALUE } from '../errors.ts'
import type { SelectedSetupOrigins } from './diagnostics.ts'

type PlanOptions = {
  apply?: boolean
  production?: boolean
  timestamp?: number
  retirementImpact?: SetupPlan['retirementImpact']
  retirementMaintenanceWindow?: boolean
  runtimeInventoryUnavailable?: boolean
  /** Deployment values read for readiness and callback URLs. */
  env?: NodeJS.ProcessEnv
}

export async function planSetup(
  input: unknown,
  state: SetupInspection,
  options: PlanOptions = {}
): Promise<SetupPlan> {
  return planParsedSetup(parseSetupChoices(input), state, options)
}

export async function planParsedSetup(
  parsed: ParsedSetupChoices,
  state: SetupInspection,
  options: PlanOptions = {}
): Promise<SetupPlan> {
  const { choices } = parsed
  const env = options.env ?? {}
  const selectedOrigins: SelectedSetupOrigins = { values: {}, errors: {} }
  const originNames = new Set<string>()
  if (hasEmailFlow(choices)) {
    originNames.add(choices.mail.backendOriginEnv)
    originNames.add(choices.mail.frontendOriginEnv)
    // Setup does not boot the app, so read mail references from `.env` like the origins.
    if (choices.mail.integration === 'adonisjs-mail')
      for (const name of [choices.mail.senderEnv, choices.mail.transportEnv])
        if (name) originNames.add(name)
  }
  const selectedNames = new Set(originNames)
  if (choices.social.status === 'enabled') {
    originNames.add(choices.social.callbackOriginEnv)
    selectedNames.add(choices.social.callbackOriginEnv)
    for (const provider of choices.social.providers) {
      const refs = choices.social.credentials[provider]
      if (refs) {
        selectedNames.add(refs.clientIdEnv)
        selectedNames.add(refs.clientSecretEnv)
      }
    }
  }
  await Promise.all(
    [...selectedNames]
      .filter((name) => envName.test(name))
      .map(async (name) => {
        try {
          selectedOrigins.values[name] = await resolveSelectedEnvironmentValue(
            state.root,
            name,
            env
          )
        } catch (error) {
          selectedOrigins.errors[name] = {
            message: error instanceof Error ? error.message : 'environment value is ambiguous',
            indirect: error instanceof E_ACCOUNT_KIT_INDIRECT_ENVIRONMENT_VALUE,
          }
        }
      })
  )
  const inventory: RetirementInventory = options.runtimeInventoryUnavailable
    ? { runtimeInventoryUnavailable: true, retirementImpact: null }
    : { runtimeInventoryUnavailable: false, retirementImpact: options.retirementImpact ?? null }
  const diagnostics = collectSetupDiagnostics(
    choices,
    state,
    {
      production: options.production ?? false,
      env,
      selectedOrigins,
      ...inventory,
      retirementMaintenanceWindow: options.retirementMaintenanceWindow ?? false,
    },
    parsed.kind === 'legacy-user-fields' ? parsed.fields : []
  )
  // Generators assume valid choices. When validation has already reported an error for the
  // choices a generator reads, its failure leaves the file out instead of hiding that report.
  // Any other failure is a setup bug and still throws.
  const generateIfInputsAllow = async <T>(
    reads: string[],
    build: () => T | Promise<T>
  ): Promise<T | null> => {
    try {
      return await build()
    } catch (error) {
      if (
        diagnostics.some(
          ({ field, severity }) =>
            severity === 'error' &&
            reads.some((prefix) => field === prefix || field.startsWith(`${prefix}.`))
        )
      )
        return null
      throw error
    }
  }
  await planMail(choices, state, diagnostics, env)
  await planUserModel(choices, state, diagnostics)
  const changes: SetupFileChange[] = []
  const retainedChoices = readRetainedSetupChoices(state)
  const priorGenerated = state.existingChoices?.authentication
    ? state.existingChoices
    : retainedChoices
  const previousChoices = state.existingChoices
  const accountFields = ['features', 'authentication', 'user', 'policy', 'mail', 'social']
  const accountConfig = await generateIfInputsAllow(accountFields, () =>
    generateAccountConfigSource(choices)
  )
  if (accountConfig !== null) {
    let previousConfig = previousChoices
      ? await generateIfInputsAllow(accountFields, () =>
          generateAccountConfigSource(previousChoices)
        )
      : null
    if (previousChoices) {
      // Older guided files omitted the diagnostic label. Match the entire old template
      // before treating the file as setup-owned.
      const legacyConfig = await generateIfInputsAllow(accountFields, () =>
        generateAccountConfigSource(previousChoices, {
          includeBackendOriginSetting: false,
        })
      )
      if (state.files['config/account_kit.ts'] === legacyConfig) previousConfig = legacyConfig
    }
    recordOwnedChange(
      changes,
      state,
      'config/account_kit.ts',
      accountConfig,
      previousConfig,
      'Configure selected services, account access callbacks and notification adapters'
    )
  }
  const environmentFields = ['features', 'mail', 'social']
  const environment = await generateIfInputsAllow(environmentFields, () =>
    generateEnvironmentTemplate(choices)
  )
  if (environment !== null) {
    let previousEnvironment = previousChoices
      ? await generateIfInputsAllow(environmentFields, () =>
          generateEnvironmentTemplate(previousChoices)
        )
      : null
    if (previousChoices?.mail.integration === 'custom') {
      const legacyEnvironment = await generateIfInputsAllow(environmentFields, () =>
        generateEnvironmentTemplate(previousChoices, { includeCustomMailReferences: true })
      )
      if (state.files['.env.account-kit.example'] === legacyEnvironment)
        previousEnvironment = legacyEnvironment
    }
    recordOwnedChange(
      changes,
      state,
      '.env.account-kit.example',
      environment,
      previousEnvironment,
      'Document deployment references'
    )
  }
  await planSessionConfigIntegration(changes, state, choices, diagnostics, env)
  if (choices.social.status === 'enabled') {
    if (state.files['config/ally.ts'] === undefined) {
      const ally = await generateIfInputsAllow(['social'], () => generateAllyConfigSource(choices))
      if (ally !== null)
        addChange(
          changes,
          state,
          'config/ally.ts',
          ally,
          'Configure selected Ally providers using deployment references and exact callbacks'
        )
    } else if (await ownsAllyConfig(state, choices)) {
      const ally = await generateIfInputsAllow(['social'], () => generateAllyConfigSource(choices))
      if (ally !== null)
        recordOwnedChange(
          changes,
          state,
          'config/ally.ts',
          ally,
          state.files['config/ally.ts']!,
          'Configure selected Ally providers using deployment references and exact callbacks'
        )
    } else
      addSetupDiagnostic(
        diagnostics,
        'config/ally.ts',
        'Review the existing Ally configuration and add selected providers without replacing existing providers',
        'action'
      )
  }
  planManagedFiles(choices, state, diagnostics, changes, priorGenerated, retainedChoices)
  await planArrayImports(changes, state, diagnostics, 'adonisrc.ts', [
    ...(choices.managed.length ? ['@adonisjs/core/providers/vinejs_provider'] : []),
    '@adonisjs/lucid/database_provider',
    '@adonisjs/limiter/limiter_provider',
    '@kevinjohn/adonisjs-account-kit/account_kit_provider',
    ...(choices.managed.length ? ['@adonisjs/auth/auth_provider'] : []),
    ...(choices.social.status === 'enabled' ? ['@adonisjs/ally/ally_provider'] : []),
    ...(choices.authentication?.strategy === 'session' && choices.managed.length
      ? ['@adonisjs/session/session_provider', '@adonisjs/shield/shield_provider']
      : []),
    ...(hasEmailFlow(choices) && choices.mail.integration === 'adonisjs-mail'
      ? ['@adonisjs/mail/mail_provider']
      : []),
  ])
  if (choices.managed.length) {
    await planRouterMiddleware(
      changes,
      state,
      diagnostics,
      choices.authentication?.strategy === 'session'
    )
    await planServerProofMiddleware(changes, state, diagnostics)
    await planSession(choices, state, diagnostics, { ...options, env })
  }
  const migrationTimestamp = options.timestamp ?? Date.now()
  const schema = await generateIfInputsAllow(['user'], () =>
    buildMigrationTemplateData(choices.user.table, choices.user.idType)
  )
  // Template reads sit outside `generateIfInputsAllow` and run without a schema: no reported choice explains
  // a read failure.
  const templates = new Map(
    await Promise.all(
      migrationNames.map(async (name) => [name, await requireMigrationTemplatePath(name)] as const)
    )
  )
  const migrationDirectory = state.migrationDirectory ?? defaultMigrationDirectory
  let migrations: ReturnType<typeof orderMigrations> = []
  if (state.migrationDirectoryError)
    addSetupDiagnostic(
      diagnostics,
      state.migrationDirectoryErrorField ?? 'config/database.ts',
      state.migrationDirectoryError
    )
  else
    try {
      migrations = orderMigrations(state.migrationNames, migrationTimestamp)
    } catch (error) {
      addSetupDiagnostic(diagnostics, migrationDirectory, (error as Error).message)
    }
  const migrationPaths = new Set<string>()
  for (const { name, filename } of migrations) {
    const template = templates.get(name)!
    if (schema === null) continue
    const path = `${migrationDirectory}/${filename}`
    migrationPaths.add(path)
    addChange(
      changes,
      state,
      path,
      await migrationContent(template, schema),
      `Review schema change ${name}; run migrations separately`
    )
  }
  if (choices.managed.length && choices.authentication)
    await planRouteImport(changes, state, diagnostics)
  // Commit the selection only after every dependent file. This preserves the previous
  // generated-content baseline when an interrupted application is replayed.
  const savedChoiceChanges: SetupFileChange[] = []
  recordOwnedChange(
    savedChoiceChanges,
    state,
    savedSetupChoicesPath,
    `${JSON.stringify(choices, null, 2)}\n`,
    state.files[savedSetupChoicesPath] ?? null,
    'Persist six-pillar application choices without secrets'
  )
  // With the saved choices unchanged, a differing generated config or an existing migration was
  // edited by the owner or written by an earlier version. Keep it and say so; blocking would turn
  // every upgrade or config edit into a permanent `--check` failure.
  const choicesUnchanged =
    state.existingChoices !== null &&
    JSON.stringify(state.existingChoices) === JSON.stringify(choices)
  for (const change of changes) {
    const keptGenerated =
      change.path === 'config/account_kit.ts' || change.path === '.env.account-kit.example'
    const keptMigration = migrationPaths.has(change.path)
    if (change.action === 'conflict' && choicesUnchanged && (keptMigration || keptGenerated)) {
      change.action = 'unchanged'
      change.content = state.files[change.path]!
      addSetupDiagnostic(
        diagnostics,
        change.path,
        keptMigration
          ? 'Existing migration differs from this version; setup keeps it. Add a new migration for any schema change'
          : 'Existing file differs from what setup generates for the saved choices; setup keeps it',
        'action'
      )
    }
    if (change.action === 'conflict')
      addSetupDiagnostic(
        diagnostics,
        change.path,
        'Existing file differs. Resolve it manually; setup will not overwrite it'
      )
    if ((change.action === 'update' || change.action === 'create') && change.path.endsWith('.ts')) {
      try {
        await parseSetupSource(change.content)
      } catch {
        addSetupDiagnostic(
          diagnostics,
          change.path,
          'Proposed TypeScript is invalid; reconcile this application layout before setup writes files'
        )
      }
    }
  }
  let plannedEndpointLocations: Array<{ name: string; method: string; path: string }> = []
  try {
    plannedEndpointLocations = planSelectedManagedRoutes(choices).map(({ name, method, path }) => ({
      name,
      method,
      path,
    }))
  } catch {
    // Invalid choices are reported above; preview remains inspectable.
  }
  const endpointLocations = choices.authentication?.applicationRouteRevocation
    ? plannedEndpointLocations
    : []
  const endpoints = endpointLocations.map(({ name }) => name)
  const missingPackages = await planDependencies(choices, state, diagnostics)
  await planLimiter(state, diagnostics, env)
  return planSummary({
    choices,
    state,
    options: { ...options, retirementImpact: inventory.retirementImpact },
    changes: [...changes, ...savedChoiceChanges],
    diagnostics,
    endpoints,
    endpointLocations,
    missingPackages,
    env: {
      ...env,
      ...Object.fromEntries(
        [...originNames].map((name) => [name, selectedOrigins.values[name] ?? undefined])
      ),
    },
  })
}

/** Setup owns `config/ally.ts` while it is exactly what setup generates for these or the saved choices. */
async function ownsAllyConfig(state: SetupInspection, choices: SetupChoices): Promise<boolean> {
  const existing = state.files['config/ally.ts']
  for (const selection of [choices, state.existingChoices]) {
    if (selection?.social.status !== 'enabled') continue
    try {
      if (generateAllyConfigSource(selection) === existing) return true
    } catch {
      // Saved choices this version cannot render do not claim the file.
    }
  }
  return false
}
