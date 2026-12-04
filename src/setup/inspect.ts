import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import { pendingSetupChoicesPath, savedSetupChoicesPath } from './changes.ts'
import { realpath } from 'node:fs/promises'
import { readRegularFile } from './safe_path.ts'
import type { SetupChoices, SetupInspection } from './types.ts'
import { newerFileHint, requireSetupChoices, UnsupportedSetupChoice } from './parse.ts'
import { inspectGuards } from './guard_inspection.ts'
import { inspectDatabaseKind } from './database_inspection.ts'
import { readStaticRouteDefinitions } from './route_inspection.ts'
import { readInstalledPackageVersions } from './installed_packages.ts'
import { resolveDefaultMigrationDirectory, inspectMigrationDirectory } from './migration_paths.ts'
import { E_ACCOUNT_KIT_INVALID_SETUP_SOURCE, E_ACCOUNT_KIT_MIGRATION_DIRECTORY } from '../errors.ts'

const inspectedFiles = [
  'package.json',
  'adonisrc.ts',
  'config/auth.ts',
  'config/database.ts',
  'config/limiter.ts',
  'config/mail.ts',
  'config/ally.ts',
  'config/shield.ts',
  'config/session.ts',
  'config/account_kit.ts',
  savedSetupChoicesPath,
  pendingSetupChoicesPath,
  'start/routes.ts',
  'start/kernel.ts',
  'start/account_kit_routes.ts',
  'app/services/account_kit_policy.ts',
  'app/services/account_kit_notifications.ts',
  'app/services/account_kit_users.ts',
  'app/services/account_kit_guard.ts',
  'app/middleware/account_kit_access_middleware.ts',
  'app/middleware/account_kit_proof_headers_middleware.ts',
  '.env.example',
  '.env.account-kit.example',
]

/** Static inspection deliberately does not execute application configuration or read secret values. */
export async function inspectSetup(
  applicationRoot: string,
  options: {
    onInvalidSavedChoices?: (error: unknown) => void
    migrationDirectory?: string
    env?: NodeJS.ProcessEnv
  } = {}
): Promise<SetupInspection> {
  const root = await realpath(applicationRoot)
  const files: Record<string, string> = {}
  for (const relative of inspectedFiles) {
    const value = await readRegularFile(root, relative)
    if (value !== null) files[relative] = value
  }
  const inspectionErrors: NonNullable<SetupInspection['inspectionErrors']> = {}
  const inspectSource = async <T>(
    path: string,
    inspect: (source: string) => Promise<T>,
    fallback: T
  ): Promise<T> => {
    try {
      return await inspect(files[path] ?? '')
    } catch (error) {
      if (!(error instanceof E_ACCOUNT_KIT_INVALID_SETUP_SOURCE)) throw error
      inspectionErrors[path] = {
        kind: 'invalid-typescript',
        message: `Setup cannot inspect ${path}; fix its TypeScript errors first`,
      }
      return fallback
    }
  }
  let parsedPackage: unknown
  try {
    parsedPackage = JSON.parse(files['package.json'] ?? '{}')
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
  }
  let packageJson: {
    dependencies?: Record<string, string>
    devDependencies?: Record<string, string>
  } = {}
  if (!parsedPackage || typeof parsedPackage !== 'object' || Array.isArray(parsedPackage)) {
    inspectionErrors['package.json'] = {
      kind: 'invalid-json',
      message: 'Setup cannot inspect package.json; provide a valid JSON object',
    }
  } else packageJson = parsedPackage
  const database = await inspectSource(
    'config/database.ts',
    (source) => inspectDatabaseKind(source, root, options.env),
    'unknown'
  )
  const declaredPackages = [
    ...Object.keys(packageJson.dependencies ?? {}),
    ...Object.keys(packageJson.devDependencies ?? {}),
  ]
  const installedVersions = await readInstalledPackageVersions(root, declaredPackages)
  const installedPackages = Object.keys(installedVersions)
  let migrationNames: string[] = []
  let migrationDirectory: string | undefined
  let migrationDirectoryError: string | undefined
  let migrationDirectoryErrorField: string | undefined
  if (!inspectionErrors['config/database.ts'])
    try {
      const directory = await inspectMigrationDirectory(
        root,
        files['config/database.ts'] ?? '',
        options.migrationDirectory,
        options.env,
        await resolveDefaultMigrationDirectory(files['adonisrc.ts'] ?? '')
      )
      migrationDirectory = directory.path
      migrationNames = directory.names
    } catch (error) {
      if (!(error instanceof E_ACCOUNT_KIT_MIGRATION_DIRECTORY)) throw error
      migrationDirectoryError = error.message
      migrationDirectoryErrorField = error.field
    }
  for (const name of migrationNames.filter((filename) => filename.includes('_account_kit_'))) {
    const relative = `${migrationDirectory}/${name}`
    const value = await readRegularFile(root, relative)
    if (value !== null) files[relative] = value
  }
  const readChoices = (path: string, label: string): SetupChoices | null => {
    const source = files[path]
    if (source === undefined) return null
    try {
      return requireSetupChoices(JSON.parse(source))
    } catch (error) {
      if (error instanceof InvalidArgumentsException) {
        inspectionErrors[path] = {
          kind: 'invalid-choices',
          message: `Invalid ${label} in ${path}: ${error.message}${error instanceof UnsupportedSetupChoice ? `; ${newerFileHint}` : ''}`,
        }
      } else if (error instanceof SyntaxError) {
        inspectionErrors[path] = {
          kind: 'invalid-json',
          message: `Setup cannot inspect ${path}; provide valid JSON`,
        }
      } else throw error
      if (path === savedSetupChoicesPath) options.onInvalidSavedChoices?.(error)
      return null
    }
  }
  const saved = files[savedSetupChoicesPath]
  const existingChoices = readChoices(savedSetupChoicesPath, 'saved setup choices')
  const pendingChoices = readChoices(pendingSetupChoicesPath, 'pending setup choices')
  const existingPrefix = existingChoices?.routePrefix ?? null
  const routeDefinitions = await inspectSource('start/routes.ts', readStaticRouteDefinitions, [])
  const routePaths = routeDefinitions.map(({ path }) => path)
  const { strategies, models, tokenProviders } = await inspectSource(
    'config/auth.ts',
    inspectGuards,
    { strategies: {}, models: {}, tokenProviders: {} }
  )
  return {
    root,
    existingInstallation: Boolean(
      files['config/account_kit.ts'] !== undefined || saved !== undefined
    ),
    files,
    inspectionErrors,
    guards: Object.keys(strategies),
    guardStrategies: strategies,
    guardModels: models,
    guardTokenProviders: tokenProviders,
    database,
    connection: files['config/database.ts'] ? 'default' : 'unknown',
    installedPackages,
    installedVersions,
    migrationNames,
    migrationDirectory,
    migrationDirectoryError,
    migrationDirectoryErrorField,
    existingPrefix,
    routePaths,
    routeDefinitions,
    existingChoices,
    pendingChoices,
  }
}
